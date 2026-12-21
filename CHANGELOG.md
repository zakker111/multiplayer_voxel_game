# Changelog

All notable changes to this project are recorded here. Versions match `GAME_VERSION` in `src/shared/types.ts`.

## 2.17.0 - December 21, 2026

### Fixed
- **Bots stay visible.** A bot's body parts now bake as far as the server streams them (the interest radius), so a distant bot no longer shows a floating name tag and shadow with no body. Name tags stay on at every view distance.
- **Brighter team colours.** Red and blue body paint is lighter and has more contrast, so bots stand out against grass, dirt and shadow.

### Changed
- **Terrain work scales with what changed, not the whole map.** The server now keeps spatial grids for players and emplacements, so blast and placement queries search exact radii and only nearby cells; the emplacement grid updates incrementally when an emplacement is added or removed. Support checks share one `collectUnsupportedAround` helper, edited cells and collapse work use numeric cell keys, and a blast collapses all disconnected blocks in one batched call. The client chunk queue tracks only `dirtyKeys`.
- **Blast queries cover the full stretched radius.** Blast damage stretches horizontally up to `BLAST_MAX_STRETCH` (1.2 x 1.25 = 1.5). Player and build queries now use that radius, so targets at the far edge are not missed. The placement verdict query uses `EMPLACEMENT_MAX_FOOTPRINT_RADIUS`.
- **HUD work is smaller.** The FPS badge is its own component, so its twice-a-second update does not re-render the whole HUD. A gap over one second starts a new sample window, so a hidden tab does not show a false low frame rate on resume. The scoreboard is built only while Tab is held. Server ping readings expire after 10 s, and the client probes at start and then every 2 s.
- **Terrain probe check mode.** `npm run measure:terrain -- --check` now gates remesh cost (40 ms), single collapse (60 ms) and five-slab batched collapse (100 ms). Each timing is the best of three trials. The budgets can be set with `REMESH_MS_BUDGET`, `COLLAPSE_MS_BUDGET` and `BATCH_COLLAPSE_MS_BUDGET`.
- **Tests:** 3 new spatial grid tests in `tests/spatialIndex.test.mjs`, 1 new ping expiry test in `tests/pingScoreboard.test.mjs`, and 2 new bot visibility tests in `tests/interest.test.mjs` and `tests/nameTagAtlas.test.mjs`; full suite now: 1025 tests, 1024 pass, 1 skipped.

## 2.16.3 - December 20, 2026

### Fixed
- **Gun rectangles in the model editor.** The rifle and SMG iron-sight boxes were a separate `Iron sights` group with its own `fp:<type>:sights` key. In the gun view they showed as context boxes you could not drag directly, and a quick drag across groups did nothing. Each gun is now one editable `Voxel parts` list and one override key (`fp:rifle`, `fp:smg`): 46 boxes on the rifle, 58 on the SMG. Every rectangle can be selected, dragged, resized, recoloured or deleted freely.
- **Old edits are kept.** Body-only saves and old `fp:<type>:sights` saves merge when loaded. Older exported JSON files with a separate sights group still import.
- **Tests:** 1 new test in `tests/botParts.test.mjs`; 4 new snapshot tests in `tests/defaultExports.test.mjs` lock the default body (37 boxes), spade (23), pickaxe (11) and MG Nest (10) to the exact exported box sizes and positions; full suite now: 1023 tests, 1022 pass, 1 skipped.

## 2.16.2 - December 20, 2026

### Fixed
- **Invisible voxels on bots and players.** Two faults caused missing or wrong-size boxes:
  - The bot rig merges boxes into shared batches by part `kind`, and the game cached one geometry size, scale and colour per kind from its first box. A later box with the same kind but a different size (the exported body's lower legs `0.2 x 0.3 x 0.25` and upper legs `0.16 x 0.46 x 0.25`, both `leg-${team}`) reused the first box's size instead of its own. The rig now gives every different size or colour under the same kind its own batch key.
  - Body colours, gun materials and vehicle colours/materials threw on a missing or unknown key, which stopped the whole builder before any box of that model was added. Unknown colours/materials now fall back to visible paints (skin, gun metal, mid metal, paint), and an unknown or malformed shape draws a visible 0.25 m box.
- **Exported models are now the defaults.** The body, spade, pickaxe and MG Nest exports replace the old designs with their shapes, sizes, positions, pivots and colours kept:
  - Body: 37 boxes used directly (`BODY_DESIGN` / `BODY_MODEL` in `src/game/models/body.ts`), no second voxel pass. This keeps the taller upper legs and the top torso/neck box.
  - Spade: 23 boxes in `models/fp-spade.json`, loaded directly. Pickaxe: 11 boxes in `models/fp-pickaxe.json`, loaded directly.
  - MG Nest: the 10 exported boxes are used exactly (post tint `0x555b63`), without splitting them into 0.4 m blocks again.
  - Rifle: the export matched the existing `models/fp-rifle.json`; no change was needed.
- **Tests:** 3 new cases in `tests/botParts.test.mjs` cover the split leg batch, an unknown body colour fallback and an unknown gun material fallback. Full suite: 1013 tests, 1012 pass, 1 skipped.

## 2.16.1 and earlier

Earlier releases are recorded in `TODO.md` and `AGENTS.md`.

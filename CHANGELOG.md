# Changelog

All notable changes to this project are recorded here. Versions match `GAME_VERSION` in `src/shared/types.ts`.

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

---
name: assetgrove-tiles
description: Load when an Assetgrove project makes a terrain tile set between two terrains that tile seamlessly (corner-16, blob-47, side-16 or corner-16-2x2), composed from two generated textures; generates object tiles held to a grid and a palette; or imports a bought or hand-drawn tile sheet by cell (a terrain sheet in one of those layouts with its terrains, or a plain grid), with animated tiles (water, fire) and cell labels (kind, walkable, draws above or below). Needs the optional @clockgrove/assetgrove-tiles package listed in the developer settings; covers the tiles:terrain, tiles:objects and tiles:sheet kinds, importing a sheet with its origin, the profile blocks, the layouts and their autotile tables, the corner-16 cell table, the composed path, the tiles:grid, tiles:palette, tiles:in-cell, tiles:animation, tiles:class-uniformity, tiles:corners and tiles:seam-quality checks, cell labels, changing one tile and the limits.
---

# Assetgrove for tiles

`@clockgrove/assetgrove-tiles` is a pack: it loads only once a person lists it under `extensions` in the developer settings. It adds the kind `tiles:terrain`: a terrain tile set between two terrains as one sheet, composed from two generated seamless textures; the kind `tiles:objects`: nine generated object tiles on a 3 × 3 grid; and the kind `tiles:sheet`: a bought or hand-drawn sheet, imported by cell.

## Set it up

- Install it beside core and list `@clockgrove/assetgrove-tiles` in `extensions`.
- Add `kinds["tiles:terrain"]` to the target profile. `tileSize` is the side of one square tile in whole pixels; the `corner-16` sheet is `4 * tileSize` square. `layout` is optional (`kinds.<kind>.layout`).

```json
{ "kinds": { "tiles:terrain": { "tileSize": 16 } } }
```

A profile without the block exits 2 `invalid_input` at plan, as does a spec without both terrains.

## Make a set

Name the two terrains in the spec, `lower` and `upper`:

```json
{
  "kind": "tiles:terrain",
  "assetId": "grass-dirt",
  "fields": { "terrains": { "lower": "dirt", "upper": "grass" } }
}
```

Then `assetgrove stage --spec <spec.json> --bible <BIBLE.md> --profile <profile.json>`; add `--dry-run` for the forecast. The output is one image whose `output.fields` are `{ layout, grid, terrains, autotile }`, with `layout` `corner-16` and `autotile` its table. The model paints, the pack composes: two `tiles:texture` calls (role `image`) each paint one terrain's seamless texture, scaled to cover `tileSize` square; the pack then composes every cell in table order, blending the two textures through a mask built from the cell's autotile entry, and applies the profile's alpha and colour rule. No model draws the sheet, so its cells are where the table puts them by construction. Routes: settings `routes["tiles:texture"]`, `routes["tiles:seams"]` and `routes["tiles:labels"]`, else roles `image`, `decisions` and `vision`. The forecast holds two texture calls per candidate.

- `fields.layout` (optional): `corner-16` (default), `blob-47` (12 × 4), `side-16` or `corner-16-2x2`. Ask for the layout the person's engine or pack expects; the Godot tile-set export takes all four.
- `fields.transition` (optional): `hard` (default, each pixel one terrain; the one for pixel art), `soft` (a blend across the boundary) or `ragged` (a wobbling boundary, seeded per candidate).
- The record: the candidate's provenance holds both texture calls and a `tiles:compose` step (layout, grid, transition, seed, the masks, the style, the textures' pixel hashes), and the two textures are written beside it as `c<n>-tiles-terrain/lower.png` and `upper.png`. Composing them again with the step's parameters gives the sheet. If a set looks wrong, the textures are what to judge: stage again, or change the bible's style notes, rather than editing cells.

## Make object tiles

Nine unrelated objects for a top-down or isometric game, one per cell, as one sheet. Add `kinds["tiles:objects"]` with `tileSize` to the profile, and name exactly nine objects in cell order (top left, row by row):

```json
{ "kind": "tiles:objects", "assetId": "garden-things", "fields": { "objects": ["a wooden crate", "a clay pot", "a round bush", "a grey rock", "a tree stump", "a signpost", "a log", "a flower bed", "a lantern"] } }
```

Then `assetgrove stage --spec <spec.json> --bible <BIBLE.md> --profile <profile.json>`. One `tiles:objects` call (role `image`) draws them on a flat `#ff00ff` background; the background is made transparent, the sheet fitted to 3 × 3 cells of `tileSize` (layout `none`, so the Godot tile-set export takes it) and the profile's alpha and colour rule applied. `tiles:grid` (every cell drawn), `tiles:palette` and `tiles:in-cell` filter it. For pixel art, put the look in the bible's style notes and use a palette profile. Routes: settings `routes["tiles:objects"]` and `routes["tiles:labels"]`, else roles `image` and `vision`.

- Nine objects, no other count: another is refused at plan (exit 2 `invalid_input`). For more, make more sheets.
- This shape is the one qualified on real routes: `openai/gpt-image-2` (the `image` default) and `bfl/flux-2-pro`, at 16 px cells. On another model or cell size it is unmeasured; the checks still filter what misses the grid.
- Do not ask for a larger autotile layout of objects (a 47-tile blob or similar): no route held one. Make terrain as `tiles:terrain` (it composes blob-47 too), render from 3D, or import a bought sheet.

## Import a bought or hand-drawn sheet

A sheet a person bought or drew is the kind `tiles:sheet`, imported with `assetgrove import --spec <spec.json> --sheet <file> --profile <profile.json> --origin <origin.json> --tool <name> --asset <id>`. It takes the file in by cell with its bytes as given and stages it as candidate `c1` of a run; a person picks it. No model call, no spend.

```json
{ "kind": "tiles:sheet", "assetId": "meadow", "fields": { "layout": "blob-47", "grid": { "cellWidth": 16, "cellHeight": 16, "margin": 1, "spacing": 2 }, "terrains": { "lower": "dirt", "upper": "grass" } } }
```

- State the grid as the person gives it: `cellWidth`, `cellHeight`, and `margin` and `spacing` (default 0), whole pixels. Columns and rows follow from the image.
- If the person does not know it, leave `fields.grid` out: the import reads it from the gutters, stages nothing, and exits 2 `invalid_input` with `fields.read.grid`. Show it to the person; once they confirm it, write it into the spec and import again. A sheet without gutters cannot be read: ask for the cell size.
- Declare the layout as `fields.layout` (`corner-16`, `blob-47`, `side-16`, `corner-16-2x2` or `none`); a declared layout is used as stated. If it is left out and the grid's columns × rows fit terrain layouts, the import stages nothing and exits 2 `invalid_input` with `fields.read.layouts`, the fitting names. Show them to the person; once they say which one the sheet is (or `none`), write it as `fields.layout` and import again. Never pick one for them. A grid that fits none imports as `none`.
- `fields.terrains` `{ lower, upper }` is optional and recorded as given.
- `--origin` must be third-party: `source` the supplier, `evidence` the evidence of purchase, `terms` the licence terms as the person read them (core's sheet-import docs, Declared origins). Never invent them.
- `tiles:grid` runs on the import; a failure refuses it (exit 2), naming the size or the empty cell. Empty cells are kept and listed in `fields.emptyCells`; one the layout's autotile table needs is refused; a cell the table marks optional (`?`, the blank spare of `blob-47` and `corner-16-2x2`) may be empty. `tiles:palette` does not run on an import: a bought sheet keeps its supplier's colours.
- An animated tile (water, fire) is one tile with frames: add `fields.animations`, `[{ "frames": ["r0c0", "r0c1", "r0c2"], "durationMs": 150 }]`, cell addresses base tile first (at least two) and the time of each frame in ms. Ask the person which cells are the frames. `tiles:animation` refuses the import when a frame is off the grid or used twice, the layout has an autotile table (`corner-16`, `blob-47`, `side-16`, `corner-16-2x2`), or the last frame jumps back to the first; fix the declaration or the art, do not retry as is.
- Never `stage` a `tiles:sheet` spec: it is refused.

## Label the cells

A `tiles:sheet` cell can carry a kind, whether it is walkable, and whether it draws above or below characters. State them in the spec as `fields.cellLabels`:

```json
{ "cellLabels": { "grid": { "cellWidth": 16, "cellHeight": 16, "margin": 1, "spacing": 2 }, "cells": { "r0c0": { "kind": "ground", "walkable": true, "draw": "below" } } } }
```

- `kind` is one of the project's tile kinds: `ground`, `wall`, `object`, `water` by default, or `tileKinds` in the nearest `.assetgrove/labels.json` at or above the `--profile` file's directory (keep the profile in the project). Any other kind is refused `invalid_input`, as is an address outside the grid or on an animated tile's later frame (label its first frame).
- `assetgrove import --spec <spec.json> --sheet <file> --propose-labels` (with the other import options) asks a model once (`tiles:labels`, role `vision`, paid) to label the drawn cells from the image. It stages nothing and exits 0 with `fields.read.cellLabels`. Show the proposal to the person; once they confirm it, write it into the spec as `fields.cellLabels` and import again. Never confirm it yourself.
- A generated `tiles:terrain` or `tiles:objects` candidate gets labels proposed at stage: one planned `tiles:labels` call (role `vision`) per candidate, in the forecast, written as `c<n>-tiles-terrain/labels.json` (`c<n>-tiles-objects/labels.json`) beside the candidate. Show them to the person and, once they confirm them (correcting the file first if needed), give the person the command `assetgrove pick --run <run> --candidate c<n> --target <dir> --labels <file>` to run; do not run it yourself. A pick with `--labels` needs a person's confirmation even under headless settings and even when the developer settings delegate `pick` to the agent (a delegation never answers it). `pick_batch` takes no labels. Picked without `--labels`, the sheet carries no labels.
- `cellLabels.grid` is the grid the labels were confirmed on. A re-import of the sheet carries the labels while the cell size, margin and spacing are unchanged, even if the pixels changed; with another grid it is refused `invalid_input`: propose again.
- The Godot tile-set preset writes the labels into the tile set.

## The sheet

A sheet is one image cut into a grid of cells, with a layout that gives the cells their meaning. `output.fields` carries `layout` and `grid`:

- `grid`: `{ cellWidth, cellHeight, columns, rows, margin, spacing }`, all whole pixels. `margin` applies on every side of the sheet and `spacing` between every pair of neighbouring cells. Cell `(column, row)` starts at `x = margin + column * (cellWidth + spacing)`, `y = margin + row * (cellHeight + spacing)`. The sheet is `2 * margin + columns * cellWidth + (columns - 1) * spacing` wide, and likewise tall.
- `layout`: a name in the pack's layouts list. `corner-16` (4 × 4), `blob-47` (12 × 4), `side-16` (4 × 4) and `corner-16-2x2` (4 × 4) fix a grid and carry an autotile table; `none` fixes nothing: a plain grid of unrelated tiles.
- cell address: `r<row>c<column>`, zero-based from the top left, so `r1c1` is row 1, column 1. Review notes, labels and exports point at a cell by it.

## Autotile layouts

A layout's `autotile` table, recorded as `output.fields.autotile`, is `{ mode, tiles }`: `tiles` in row-major order, each `{ cell, terrain, peering }` with `cell` an address (`r0c1`), `terrain` the centre and `peering` a record of neighbour to terrain, all 0 (lower) or 1 (upper). Modes: `corners` (nw ne sw se), `sides` (n e s w), `corners-and-sides` (n ne e se s sw w nw). `blob-47`, `side-16` and `corner-16-2x2` are Godot 3's autotile templates ("3x3 minimal", "3x3 16 tiles", "2x2"), which published Godot packs are drawn to.

## The corner-16 cell table

16 tiles on a 4 × 4 grid. Each tile labels its four corners `L` (lower terrain) or `U` (upper). Tile `i` has corner bits NW = 1, NE = 2, SW = 4, SE = 8, set for `U`, and sits at column `i % 4`, row `floor(i / 4)`, origin top-left. Tile 5 is NW `U`, NE `L`, SW `U`, SE `L`; tile 15 is `UUUU`.

| Tile | Column | Row | Address | NW  | NE  | SW  | SE  |
| ---: | -----: | --: | ------- | --- | --- | --- | --- |
| 0 | 0 | 0 | r0c0 | L   | L   | L   | L   |
| 1 | 1 | 0 | r0c1 | U   | L   | L   | L   |
| 2 | 2 | 0 | r0c2 | L   | U   | L   | L   |
| 3 | 3 | 0 | r0c3 | U   | U   | L   | L   |
| 4 | 0 | 1 | r1c0 | L   | L   | U   | L   |
| 5 | 1 | 1 | r1c1 | U   | L   | U   | L   |
| 6 | 2 | 1 | r1c2 | L   | U   | U   | L   |
| 7 | 3 | 1 | r1c3 | U   | U   | U   | L   |
| 8 | 0 | 2 | r2c0 | L   | L   | L   | U   |
| 9 | 1 | 2 | r2c1 | U   | L   | L   | U   |
| 10 | 2 | 2 | r2c2 | L   | U   | L   | U   |
| 11 | 3 | 2 | r2c3 | U   | U   | L   | U   |
| 12 | 0 | 3 | r3c0 | L   | L   | U   | U   |
| 13 | 1 | 3 | r3c1 | U   | L   | U   | U   |
| 14 | 2 | 3 | r3c2 | L   | U   | U   | U   |
| 15 | 3 | 3 | r3c3 | U   | U   | U   | U   |

Each cell as its index and corners NW NE / SW SE:

```text
      col 0     col 1     col 2     col 3
row 0   0 LL/LL   1 UL/LL   2 LU/LL   3 UU/LL
row 1   4 LL/UL   5 UL/UL   6 LU/UL   7 UU/UL
row 2   8 LL/LU   9 UL/LU  10 LU/LU  11 UU/LU
row 3  12 LL/UU  13 UL/UU  14 LU/UU  15 UU/UU
```

## Read the checks

- `tiles:grid` is exact, free and filters, on a generated and an imported sheet alike. The sheet must be exactly its grid's size (the layout's cells of `tileSize` for `tiles:terrain`, `4 * tileSize` square for `corner-16`, `3 * tileSize` for `tiles:objects`), no cell its layout's autotile table needs may be empty, and on `tiles:objects` no cell may be empty (no pixel at or above the profile's alpha threshold); other empty cells, such as any under `none`, pass and are listed as kept. It gives one reason per empty cell, naming it (`cell r1c1 is empty: ...`), or one for a wrong size. Do not retry the same image.
- `tiles:class-uniformity` is exact, free and filters. A class is a side and the corner-label pair along it, read along the side: north NW NE, south SW SE, west NW SW, east NE SE. The outermost 1-px strip of each tile is compared byte-exact as RGBA within its class; the strip most of the class shares wins, ties to the lowest index. A failing reason names the cell, the tile and the side. It applies only when the profile's resolved colour rule is `palette`; otherwise it passes with a reason starting `skipped:` that says why. On a sheet of the wrong size it is skipped too, as `tiles:grid` reports it. A composed sheet keeps it by construction. On a set of another layout than `corner-16` it passes as `skipped:`.
- `tiles:corners` is exact, free and filters a `tiles:terrain` sheet under every colour rule: each cell's four corners must be its corner-16 table entry's. It reads the two terrains from the sheet (two colour clusters of the cells' quarter-tile corner patches, the lower one being tile 0's) and a corner as the terrain at least 0.7 of its patch's pixels are nearer. A failing reason names the cell, the tile and the corners expected and found (`U` upper, `L` lower, `?` mixed, `-` empty). On a sheet of the wrong size, or of another layout than `corner-16`, it is skipped. A composed sheet passes by construction, so a failure means a cell was changed (by hand or `request-change`): undo that change.
- `tiles:palette` is exact, free and filters, on generated kinds (`tiles:terrain`, `tiles:objects`), not on `tiles:sheet` imports. Under a palette colour rule every visible pixel must be a palette colour (the profile's, else the bible's); otherwise it passes as `skipped:`.
- `tiles:in-cell` is exact, free and filters, on `tiles:objects`: no visible pixel on a cell's outermost ring (the grid would cut the object) and each object at least 5% of its cell. Its reason names the cell. Stage again rather than editing: a failing sheet usually has one object drawn too large or off centre.
- `tiles:animation` is exact and free, and runs on a `tiles:sheet` import that declares `fields.animations`. It refuses the import (exit 2) when a frame is off the grid or used twice, the layout has an autotile table, or the last frame jumps back to the first (see "Import a bought or hand-drawn sheet").
- `tiles:seam-quality` asks a model one boolean question (operation `tiles:seams`, role `decisions`) over the atlas and a wrap preview of the layout's pure tiles (on corner-16, 0 and 15) repeated 2 × 2. It is advisory (`shadow`) and never filters, as the pack ships no stability entry. Treat its reasons as a prompt for a person.

## Change one tile

Mark the tile's cell with `request-change`, using `cellBox(grid, cell)`: `x = margin + column * (cellWidth + spacing)`, `y = margin + row * (cellHeight + spacing)`, `w = cellWidth`, `h = cellHeight`. Tile 5 is cell `r1c1`; at `tileSize` 16 its box is `16,16,16,16`:

```sh
assetgrove request-change <address> --region "16,16,16,16 : the dirt looks too green at the corners"
```

The edit runs the kind's exact checks, and a failing edit is filtered.

## Limits

The pack generates terrain sets, composed in any of the four autotile layouts, and nine object tiles on 3 × 3. `none` and any margin or spacing are imported, recorded and addressed but not generated. Two terrains per set. Square tiles.

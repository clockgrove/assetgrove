---
name: assetgrove-tiles
description: Load when an Assetgrove project makes a terrain tile set between two terrains that tile seamlessly (corner-16, blob-47, side-16 or corner-16-2x2), composed from two generated textures; generates object tiles held to a grid and a palette; or imports a bought or hand-drawn tile sheet by cell (a terrain sheet in one of those layouts with its terrains, or a plain grid), with animated tiles (water, fire) and cell labels (kind, walkable, draws above or below). Needs the optional @clockgrove/assetgrove-tiles package listed in the developer settings; covers the tiles:terrain, tiles:objects and tiles:sheet kinds, importing a sheet with its origin, the profile blocks, the layouts and their autotile tables, the corner-16 cell table, the composed path, the tiles:grid, tiles:palette, tiles:in-cell, tiles:animation, tiles:class-uniformity, tiles:corners and tiles:seam-quality checks, cell labels, changing one tile and the limits.
---

# Assetgrove for tiles

`@clockgrove/assetgrove-tiles` loads only once a person lists it under `extensions` in the developer settings. It adds three kinds:

- `tiles:terrain`: a terrain set between two terrains, composed from two generated seamless textures.
- `tiles:objects`: nine generated object tiles on a 3 × 3 grid.
- `tiles:sheet`: a bought or hand-drawn sheet, imported by cell.

## Make a terrain set

Add `kinds["tiles:terrain"]` with `tileSize` (the side of one square tile, whole pixels) to the target profile, and name the two terrains in the spec:

```json
{ "kinds": { "tiles:terrain": { "tileSize": 16 } } }
```

```json
{ "kind": "tiles:terrain", "assetId": "grass-dirt", "fields": { "terrains": { "lower": "dirt", "upper": "grass" } } }
```

Then `assetgrove stage --spec <spec.json> --bible <BIBLE.md> --profile <profile.json>`; add `--dry-run` for the forecast. A missing block or terrain exits 2 `invalid_input` at plan.

- `fields.layout` (optional): `corner-16` (default, 4 × 4), `blob-47` (12 × 4), `side-16` or `corner-16-2x2` (4 × 4). Ask for the layout the person's engine or pack expects; the Godot tile-set preset takes all four.
- `fields.transition` (optional):
  - `hard` (default): each pixel is one terrain; the one for pixel art.
  - `soft`: a smoothstep blend between weights 0.3 and 0.7.
  - `ragged`: as `hard`, with the boundary moved by up to 0.12 by a seeded wobble that repeats every tile.
- Plan holds two `tiles:texture` calls (role `image`), one `tiles:seams` (role `decisions`) and one `tiles:labels` (role `vision`) per candidate. An operation with no route exits 2.

**How it is made.** No model draws the sheet. Each texture call paints one terrain's seamless texture, scaled to cover `tileSize` square. The pack blends the two textures in each cell through a mask, then applies the profile's alpha and colour rule. The mask interpolates a 3 × 3 grid of control values (corners, side midpoints, centre) taken from the cell's autotile entry:

- `corners`: the corners are the entry's, the rest their means.
- `sides`: the sides and centre are the entry's; a corner is upper only when both its sides are.
- `corners-and-sides`: all nine are the entry's.

So tiles sharing a side's labels share that edge exactly, and a sheet passes `tiles:corners` and `tiles:class-uniformity` by construction. `side-16` is the exception: its corners come from the two sides that meet there, so edges with the same side label differ at concave corners.

**The record.** The candidate's provenance holds both texture calls and a `tiles:compose` step (layout, grid, tile size, transition, seed, the masks, the style, the textures' pixel hashes). The textures are written beside it as `c<n>-tiles-terrain/lower.png` and `upper.png`. If a set looks wrong, judge the textures: stage again, or change the bible's style notes, rather than editing cells.

`output.fields` are `{ layout, grid, terrains, autotile }`.

## Make object tiles

Add `kinds["tiles:objects"]` with `tileSize` to the profile, and name exactly nine objects in cell order (top left, row by row):

```json
{ "kind": "tiles:objects", "assetId": "garden-things", "fields": { "objects": ["a wooden crate", "a clay pot", "a round bush", "a grey rock", "a tree stump", "a signpost", "a log", "a flower bed", "a lantern"] } }
```

Then `assetgrove stage`. One `tiles:objects` call (role `image`) draws them on a flat `#ff00ff` background; pixels within RGB distance 64 of the border's median colour become transparent. The sheet is fitted to 3 × 3 cells of `tileSize`, layout `none`, and the profile's alpha and colour rule applied. `tiles:grid` (every cell drawn), `tiles:palette` and `tiles:in-cell` filter it. For pixel art, put the look in the bible's style notes and use a palette profile.

- Another count than nine exits 2 at plan. For more objects, make more sheets.
- This shape is qualified on `openai/gpt-image-2` (the `image` default) and `bfl/flux-2-pro`. On another model it is unmeasured; the checks still filter what misses the grid.
- Do not ask for a larger autotile layout of objects: no route held one. Make terrain as `tiles:terrain` (it composes blob-47 too), or import a bought sheet.

## Import a bought or hand-drawn sheet

A sheet a person bought or drew is the kind `tiles:sheet`, imported with `assetgrove import --spec <spec.json> --sheet <file> --profile <profile.json> --origin <origin.json> --tool <name> --asset <id>`. It takes the file in by cell, bytes as given, and stages it as candidate `c1`; a person picks it. No model call, no spend.

```json
{ "kind": "tiles:sheet", "assetId": "meadow", "fields": { "layout": "blob-47", "grid": { "cellWidth": 16, "cellHeight": 16, "margin": 1, "spacing": 2 }, "terrains": { "lower": "dirt", "upper": "grass" } } }
```

- State the grid as the person gives it: `cellWidth`, `cellHeight`, and `margin` and `spacing` (default 0), whole pixels. Columns and rows follow from the image.
- If the person does not know it, leave `fields.grid` out. The import reads it from the gutters (rows and columns wholly transparent or wholly the top-left pixel's colour), stages nothing, and exits 2 with `fields.read.grid`. Show it to the person; once they confirm it, write it into the spec and import again. A sheet without gutters cannot be read: ask for the cell size.
- Declare `fields.layout` (`corner-16`, `blob-47`, `side-16`, `corner-16-2x2` or `none`). Left out, when the grid fits terrain layouts, the import exits 2 with `fields.read.layouts`. Show them; once the person says which (or `none`), write it and import again. Never pick one for them. A grid that fits none imports as `none`.
- `fields.terrains` `{ lower, upper }` is optional and recorded as given.
- `--origin` must be third-party: `source` the supplier, `evidence` the proof of purchase, `terms` the licence terms as the person read them. Never invent them.
- `tiles:grid` runs on the import; a failure exits 2, naming the size or the empty cell. Empty cells are kept and listed in `fields.emptyCells`. One the layout's autotile table needs is refused; one it marks optional (the blank spare of `blob-47` and `corner-16-2x2`) may be empty. `tiles:palette` does not run: a bought sheet keeps its colours.
- An animated tile (water, fire) is one tile with frames: `fields.animations`, `[{ "frames": ["r0c0", "r0c1", "r0c2"], "durationMs": 150 }]`, base tile first, at least two frames, `durationMs` above 0. Ask the person which cells are the frames. `tiles:animation` refuses the import when:
  - a frame is off the grid or used twice;
  - the layout has an autotile table;
  - the last frame jumps from the first beyond core's `qa.loopSeam` bound.

  Fix the declaration or the art; do not retry as is.
- Never `stage` a `tiles:sheet` spec: it exits 2.

## Label the cells

A cell can carry a kind, whether it is walkable, and whether it draws above or below characters, as `fields.cellLabels`:

```json
{ "cellLabels": { "grid": { "cellWidth": 16, "cellHeight": 16, "margin": 1, "spacing": 2 }, "cells": { "r0c0": { "kind": "ground", "walkable": true, "draw": "below" } } } }
```

- `kind` is one of the project's tile kinds: `tileKinds` in the nearest `.assetgrove/labels.json` at or above the `--profile` file's folder, else `ground`, `wall`, `object`, `water`. Keep the profile in the project. Another kind exits 2, as does an address outside the grid or on an animated tile's later frame (label its first frame).
- `assetgrove import ... --propose-labels` asks a model once (`tiles:labels`, role `vision`, paid) to label the drawn cells. It stages nothing and exits 0 with `fields.read.cellLabels`. Show the proposal; once the person confirms it, write it into the spec and import again. Never confirm it yourself.
- A generated `tiles:terrain` or `tiles:objects` candidate gets labels proposed at stage, written as `c<n>-tiles-terrain/labels.json` (`c<n>-tiles-objects/labels.json`). Show them and, once the person confirms them (correcting the file if needed), give them `assetgrove pick --run <run> --candidate c<n> --target <dir> --labels <file>` to run; do not run it yourself. A pick with `--labels` needs a person's confirmation even under headless settings or a `pick` delegation. `pick_batch` takes no labels. Picked without `--labels`, the sheet has none.
- `cellLabels.grid` is the grid the labels were confirmed on. A re-import keeps them while cell size, margin and spacing are unchanged; with another grid it exits 2: propose again.
- The Godot pack's `godot:tile-set` writes the labels into the TileSet.

## The sheet

`output.fields.grid` is `{ cellWidth, cellHeight, columns, rows, margin, spacing }`, whole pixels: `margin` on every side, `spacing` between neighbouring cells. Cell `(column, row)` starts at `x = margin + column * (cellWidth + spacing)`, `y = margin + row * (cellHeight + spacing)`. A cell's address is `r<row>c<column>`, zero-based from the top left.

`output.fields.autotile` is `{ mode, tiles }`: `tiles` in row-major order, each `{ cell, terrain, peering }`, `terrain` the centre and `peering` neighbour to terrain, all 0 (lower) or 1 (upper). Modes: `corners` (nw ne sw se: `corner-16`, `corner-16-2x2`), `sides` (n e s w: `side-16`), `corners-and-sides` (n ne e se s sw w nw: `blob-47`). `none` has no table.

## The corner-16 cell table

Tile `i` sits at column `i % 4`, row `floor(i / 4)`. Its corner bits NW = 1, NE = 2, SW = 4, SE = 8 are set for `U` (upper); `L` is lower. Each cell as its index and corners NW NE / SW SE:

```text
      col 0     col 1     col 2     col 3
row 0   0 LL/LL   1 UL/LL   2 LU/LL   3 UU/LL
row 1   4 LL/UL   5 UL/UL   6 LU/UL   7 UU/UL
row 2   8 LL/LU   9 UL/LU  10 LU/LU  11 UU/LU
row 3  12 LL/UU  13 UL/UU  14 LU/UU  15 UU/UU
```

## Read the checks

Exact checks are free and filter. A check that does not apply passes with a reason starting `skipped:`.

- **`tiles:grid`**, every kind. The sheet must be exactly its grid's size, and no cell the layout's table needs may be empty; on `tiles:objects` no cell may be empty. A cell is empty when no pixel reaches the profile's alpha threshold. One reason for a wrong size (`the sheet is 60 × 60, not 64 × 64 (4 × 4 cells of 16 × 16 px)`), or one per empty cell (`cell r1c1 is empty: ...`). Do not retry the same image.
- **`tiles:class-uniformity`**, `tiles:terrain`. A class is a side and its corner-label pair: north NW NE, south SW SE, west NW SW, east NE SE. Each tile's outermost 1-px strip on that side is compared byte-exact as RGBA within its class; the strip most of the class shares wins, ties to the lowest index. A failing reason names the cell, tile, side and class. It is skipped unless the resolved colour rule is `palette`, on a wrong-size sheet, and on layouts other than `corner-16`.
- **`tiles:corners`**, `tiles:terrain`, every colour rule. Each cell's corners must be its table entry's. It reads the terrains from the sheet. Quarter-tile corner patches (`max(1, floor(tileSize / 4))` px) fall into two colour clusters, ignoring pixels below alpha 128. The lower terrain is the cluster tile 0 holds more of. A corner is a terrain when at least 0.7 of its pixels are nearer it; else mixed (`?`), or empty (`-`). A sheet with the two terrains swapped everywhere reads as correct. A failure means a cell was changed (by hand or `request-change`): undo that change. Skipped on a wrong-size sheet or another layout.
- **`tiles:palette`**, `tiles:terrain` and `tiles:objects`. Under a palette rule, every pixel at or above the alpha threshold must be a colour of the profile's `style.color.palette`, else the bible's. Skipped under the full rule or with no palette.
- **`tiles:in-cell`**, `tiles:objects`. No visible pixel may sit on a cell's outermost 1-px ring, and each object must cover at least 5% of its cell. Stage again rather than editing: usually one object is too large or off centre.
- **`tiles:animation`**, a `tiles:sheet` with `fields.animations`. See the import section.
- **`tiles:seam-quality`**, `tiles:terrain`. One boolean model decision (operation `tiles:seams`, role `decisions`) over the atlas and a 2 × 2 wrap preview of the pure tiles (on corner-16, 0 and 15). It is advisory (`shadow`) and never filters. Treat its reasons as a prompt for a person.

## Change one tile

Mark the tile's cell with `request-change`, its box from `cellBox(grid, cell)`: `x`, `y` as above, `w = cellWidth`, `h = cellHeight`. Tile 5 is cell `r1c1`; at `tileSize` 16 its box is `16,16,16,16`:

```sh
assetgrove request-change <address> --region "16,16,16,16 : the dirt looks too green at the corners"
```

The edit runs the kind's exact checks, and a failing edit is filtered.

## Limits

Terrain sets have two terrains and square tiles, in the four autotile layouts. Object sheets are nine tiles on 3 × 3. Grids with margin or spacing are imported, not generated. The only generated `none` sheet is `tiles:objects`' 3 × 3.

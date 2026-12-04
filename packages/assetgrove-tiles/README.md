# @clockgrove/assetgrove-tiles

The tiles pack for Assetgrove: tile sheets as assets. A corner-16 terrain tile set between two terrains, made as one atlas image and checked for its grid and its seams; a generated sheet of object tiles held to its grid and the palette; and a bought or hand-drawn sheet in a published autotile layout (corner-16, blob-47, side-16, corner-16-2x2) imported by cell with its origin on record and its cells labelled (kind, walkable, draw order) from a model's proposal a person confirms.

## Extension API

The package declares `"assetgrove": { "api": 3 }` and a peer range on `@clockgrove/assetgrove`. It declares, as extension `tiles`, the kind `tiles:terrain` with its operations `tiles:atlas`, `tiles:seams` and `tiles:labels`, its four checks and the declaration `tiles:corner16-order`, whose stability entries decide whether it generates; the kind `tiles:objects` with its operations `tiles:objects` and `tiles:labels` and its checks `tiles:grid`, `tiles:palette` and `tiles:in-cell`; and the kind `tiles:sheet`, which is imported, has the operation `tiles:labels` and the checks `tiles:grid` and `tiles:animation`.

## Install

Install it beside core and list it in the developer settings:

```json
{ "extensions": ["@clockgrove/assetgrove-tiles"] }
```

## The `tiles:terrain` kind

A set is one atlas asset: an image whose `output.fields` are `{ layout, grid, terrains, autotile }`, with `layout` `corner-16` and `autotile` its table (see [Autotile layouts](#autotile-layouts)). The spec names the two terrains as `fields.terrains`, `lower` and `upper`:

```json
{
  "kind": "tiles:terrain",
  "assetId": "grass-dirt",
  "fields": { "terrains": { "lower": "dirt", "upper": "grass" } }
}
```

The target profile carries a `kinds["tiles:terrain"]` block:

```json
{
  "kinds": {
    "tiles:terrain": {
      "tileSize": 16,
      "layout": { "media": "assets/tiles/{{spec.assetId}}.{{output.extension}}" }
    }
  }
}
```

- `tileSize`: whole pixels, the side of one square tile. The grid is 4 × 4 cells of `tileSize` with no margin or spacing, so the sheet is `4 * tileSize` square.
- `layout`: optional, as for any kind (`kinds.<kind>.layout`).

A profile without the block, or a spec without both terrains, is refused at plan: exit 2 `invalid_input`.

### Generation is refused until a route qualifies

No image route draws a corner-16 sheet in table order today: on the `image` role's default, 1 to 3 cells of 16 were right across 8 candidates, and every one failed [`tiles:corners`](#tilescorners) ([decisions](../../docs/decisions.md#a-corner-16-sheet-is-held-to-its-table-787)). So a `tiles:terrain` `stage` (with `--dry-run` or not), `estimate` of it, and `plan` are refused before any provider call or reservation: exit 2 `route_unavailable`. The reason names the `tiles:atlas` route's model and the ways to a terrain set that work:

- import a bought or hand-drawn corner-16 sheet as [`tiles:sheet`](#the-tilessheet-kind-a-bought-or-hand-drawn-sheet), with `fields.layout` `corner-16`;
- render one from 3D ([rendered sprites](../../docs/rendered-sprites.md)) and import it the same way;
- or generate object tiles as [`tiles:objects`](#the-tilesobjects-kind-generated-object-tiles).

Generation comes back on its own for a route whose model has a qualifying stability entry ([QA checks](../../docs/extensions.md#qa-checks), core's `qualifies` rule) for `tiles:corner16-order`, version 1: a model check the kind declares on operation `tiles:atlas` that carries no reasons, whose entries record a measurement of the model drawing corner-16 in table order. The pack ships none. A developer who measured their own route lists its entry in the pack's settings, `extensionSettings["@clockgrove/assetgrove-tiles"].terrainStability`: an array of stability entries (`checkId` `tiles:corner16-order`, `version` `1`, `model` the `tiles:atlas` route's model, and the counts, `measuredAt`, `measuredBy` and `labelledSetSha256` every entry carries). Core refuses a malformed entry when the pack loads (exit 2 `settings_invalid`); an entry that does not qualify leaves generation refused.

`request-change` on a terrain set already picked is not refused: an edit draws no new sheet.

## The `tiles:sheet` kind: a bought or hand-drawn sheet

A sheet someone bought or drew is imported, not generated: `assetgrove import --spec <spec.json>` takes it in by cell, with its bytes as given (no background removal, no repacking, no re-encoding), and stages it as candidate `c1` of a run that `pick` takes. It makes no model call and spends nothing, unless `--propose-labels` asks a model for [cell labels](#cell-labels).

```json
{
  "kind": "tiles:sheet",
  "assetId": "meadow",
  "fields": {
    "layout": "blob-47",
    "grid": { "cellWidth": 16, "cellHeight": 16, "margin": 1, "spacing": 2 },
    "terrains": { "lower": "dirt", "upper": "grass" }
  }
}
```

```sh
assetgrove import --sheet meadow.png --spec meadow-sheet.json --profile profile.json \
  --origin origin.json --tool "the shop's download" --digital-source-type digitalCreation --asset meadow
```

- `fields.layout`: a name from the layouts list. Declared, it is used as stated, and `none` is a layout like the others. Left out, the import works out the grid and, when its columns × rows fit one or more terrain layouts (`layoutsFitting`), stages nothing and exits 2 `invalid_input` with `fields.read.layouts` (the fitting names, plus `grid` when the grid was read), for the developer to confirm by stating `fields.layout` (or `none`) in the spec. A grid that fits no terrain layout imports as `none`.
- `fields.terrains`: optional `{ lower, upper }`, non-empty strings, recorded in `output.fields` as given.
- `fields.grid`: the cell size, and the `margin` and `spacing` (default 0), in whole pixels, as the developer states them. Columns and rows are as many whole cells as fit the image. Without `fields.grid`, the grid is read from the sheet's gutters (rows and columns that are wholly transparent or wholly the top-left pixel's colour, one margin all round, one spacing, equal cells); nothing is staged, and the import exits 2 `invalid_input` with what it read in `fields.read`, for the developer to confirm by stating it in the spec. A sheet with no gutters to read must be stated.
- `--origin` is required and third-party: the supplier as `source`, the evidence of purchase as `evidence`, and the licence `terms` (see core's [declared origins](../../docs/sheet-import.md#declared-origins)). Pick, adopt and deliver enforce the terms.
- The kind's exact check, `tiles:grid`, runs on the sheet as on a generated one, and a failing one refuses the import (exit 2). Empty cells are kept as empty: the candidate's `fields.emptyCells` lists their addresses, and an empty cell the layout's autotile table needs fails the check. `tiles:palette` does not run on an import: the sheet's colours are its supplier's, kept as given.
- `fields.animations` (optional): animated tiles, each `{ frames, durationMs }`. `frames` are cell addresses (`r<row>c<column>`), the base tile first, at least two; `durationMs` is the time of each frame in milliseconds, above 0. One tile with frames, not a tile per frame: `{ "frames": ["r0c0", "r0c1", "r0c2"], "durationMs": 150 }`.
- The exact check `tiles:animation` gives one reason per declared animation, and refuses the import (exit 2) when it fails: a frame that is malformed or off the grid, a cell used as a frame twice, a layout with an autotile table (every cell its own tile), or a loop that jumps, the last frame's distance to the first beyond core's loop-seam bound (`qa.loopSeam`). Frames share a size because every cell does. A sheet without animations gives no reason.
- `output.fields` are `{ layout, grid, emptyCells }`, with `terrains` when given, `autotile` when the layout has one, and `animations` as declared when given. The target profile's `kinds["tiles:sheet"]` block is optional and holds only core's `layout` and `values`.
- `stage` of a `tiles:sheet` spec is refused at plan (exit 2 `invalid_input`).

### Cell labels

A cell can carry a kind, whether it is walkable, and whether it draws above or below characters. A model proposes them from the image and a person confirms them by stating them in the spec as `fields.cellLabels`:

```json
{
  "cellLabels": {
    "grid": { "cellWidth": 16, "cellHeight": 16, "margin": 1, "spacing": 2 },
    "cells": { "r0c0": { "kind": "ground", "walkable": true, "draw": "below" } }
  }
}
```

- `cells`: by cell address, each `{ kind, walkable, draw }`. `kind` is one of the project's tile kinds (`tileKinds` in the nearest `.assetgrove/labels.json` at or above the `--profile` file's directory, else `ground`, `wall`, `object`, `water`), `walkable` a boolean (`false` is blocked) and `draw` `above` or `below`. Not every cell needs a label. An address outside the grid, a later frame of an animated tile (its first frame carries the tile's label), or a kind outside the project's, is refused `invalid_input`.
- `grid`: the cell size, margin and spacing the labels were confirmed on. A re-import of the sheet carries the labels while these match `fields.grid`, even when the pixels changed; with another grid the cells moved, and the import is refused `invalid_input`: propose again.
- `assetgrove import --spec <spec.json> --propose-labels` (with the other import options) makes one paid `tiles:labels` call (role `vision`) once the sheet imports cleanly by the spec. It proposes labels for the drawn cells only, stages nothing and exits 0 with `fields.read.cellLabels` for the person to confirm. A spec's import without labels and without `--propose-labels` reads no vocabulary.
- A generated `tiles:terrain` or `tiles:objects` candidate gets labels proposed at stage: one planned `tiles:labels` call (role `vision`) per candidate that passes QA, in the forecast, written as `c<n>-tiles-terrain/labels.json` (`c<n>-tiles-objects/labels.json`) beside the candidate. A person confirms them, correcting the file first if needed, with `assetgrove pick --run <run> --candidate c<n> --target <dir> --labels <file>`, which needs a person's confirmation even under headless settings. Picked without `--labels`, the sheet carries no labels.
- The labels ride in the candidate's `output.fields.cellLabels`, and the Godot pack's `godot:tile-set` writes them as custom data and whole-cell collision on each tile.

## The `tiles:objects` kind: generated object tiles

A sheet of nine unrelated object tiles (a crate, a pot, a bush) for a top-down or isometric game, generated in one call and held to its grid and the palette. The spec names the nine objects in cell order, from the top left, row by row:

```json
{
  "kind": "tiles:objects",
  "assetId": "garden-things",
  "fields": {
    "objects": [
      "a wooden crate",
      "a clay pot",
      "a round bush",
      "a grey rock",
      "a tree stump",
      "a signpost",
      "a log",
      "a flower bed",
      "a lantern"
    ]
  }
}
```

The target profile carries a `kinds["tiles:objects"]` block with the cell size:

```json
{ "kinds": { "tiles:objects": { "tileSize": 16 } } }
```

- `fields.objects`: exactly nine names. Another count is refused at plan (exit 2 `invalid_input`), as is a profile without the block.
- The sheet is 3 × 3 cells of `tileSize`, no margin or spacing, layout `none`, so the Godot tile-set export takes it as a plain atlas. `output.fields` are `{ layout, grid, objects }`.
- Generation: one `tiles:objects` call (role `image`). The prompt names the objects, the 3 × 3 cells, a flat `#ff00ff` background, the bible's palette and its style notes. Pixels within RGB distance 64 of the image border's median colour become transparent. The image is scaled to fit `3 * tileSize` square, centred, and the profile's alpha and colour rule are applied.
- Checks, all exact, free and filtering: `tiles:grid` (the size, and no cell empty: every object drawn), `tiles:palette` and `tiles:in-cell`.

This is the one shape the qualification run held to its grid (on `openai/gpt-image-2`, the `image` role's default, and `bfl/flux-2-pro`), at 16 px cells ([decisions](../../docs/decisions.md#generated-tile-sheets-object-tiles-qualify-a-larger-autotile-layout-does-not-691)). No route held a larger autotile layout, so none is generated.

## The sheet

A sheet is one image cut into a grid of cells, with a layout that gives the cells their meaning. `output.fields` carries `layout` and `grid`:

- `grid`: `{ cellWidth, cellHeight, columns, rows, margin, spacing }`, all whole pixels. `margin` applies on every side of the sheet and `spacing` between every pair of neighbouring cells. Cell `(column, row)` starts at `x = margin + column * (cellWidth + spacing)`, `y = margin + row * (cellHeight + spacing)`. The sheet is `2 * margin + columns * cellWidth + (columns - 1) * spacing` wide, and likewise tall.
- `layout`: a name in the pack's layouts list. The layouts are `corner-16` (4 × 4), `blob-47` (12 × 4), `side-16` (4 × 4), `corner-16-2x2` (4 × 4) and `none`. The first four fix a grid shape and carry an autotile table. `none` fixes nothing: a plain grid of unrelated tiles, any of which may be empty.
- cell address: `r<row>c<column>`, zero-based from the top left, so `r1c1` is row 1, column 1. Review notes, labels and exports point at a cell by it.

The pack exports `LAYOUTS`, `layoutNamed`, `autotileOf`, `layoutsFitting`, `AUTOTILE_NEIGHBOURS`, `cellAddress`, `parseCellAddress`, `cellBox`, `sheetSize`, `sheetCells`, `gridProblems`, `emptyCells`, `gridFor` and `readGrid`.

## Autotile layouts

A layout with an `autotile` table says what each cell draws. The table has one string per grid row, one space-separated token per cell: `<centre>/<bits>`, where the centre and each bit are `0` (the lower terrain) or `1` (the upper), and a leading `?` marks a cell the layout may leave blank: `tiles:grid` does not need it. The bits follow the table's mode (`AUTOTILE_NEIGHBOURS`):

| Mode                | Bits, in order      |
| ------------------- | ------------------- |
| `corners`           | nw ne sw se         |
| `sides`             | n e s w             |
| `corners-and-sides` | n ne e se s sw w nw |

`blob-47`, `side-16` and `corner-16-2x2` are Godot 3's autotile templates ("3x3 minimal", "3x3 16 tiles", "2x2"), the arrangements published Godot packs are drawn to; their per-cell data is from [TileBitTools](https://github.com/dandeliondino/tile_bit_tools)' templates (MIT), with the drawn terrain as the upper. `autotileOf(layout)` gives the table as `{ mode, tiles }`, `tiles` in row-major order, each `{ cell, terrain, peering, optional? }` with `cell` an address (`r0c1`) and `peering` a record of neighbour name to 0 or 1 and `optional` `true` on a cell the layout may leave blank (the all-lower spare of `blob-47` and `corner-16-2x2`, which Godot 3's templates leave empty); it is undefined for `none`. `tiles:terrain` and `tiles:sheet` record it as `output.fields.autotile`.

## The corner-16 cell table

A corner-16 set has 16 tiles on a 4 × 4 grid. Each tile gives a label to each of its four corners: `L`, the lower terrain, or `U`, the upper. Tile `i` has corner bits NW = 1, NE = 2, SW = 4, SE = 8, set for `U`. It sits at column `i % 4` and row `floor(i / 4)`, origin top-left. So tile 5 is NW `U`, NE `L`, SW `U`, SE `L`, and tile 15 is `UUUU`.

| Tile | Column | Row | Address | NW  | NE  | SW  | SE  |
| ---: | -----: | --: | ------- | --- | --- | --- | --- |
|    0 |      0 |   0 | r0c0    | L   | L   | L   | L   |
|    1 |      1 |   0 | r0c1    | U   | L   | L   | L   |
|    2 |      2 |   0 | r0c2    | L   | U   | L   | L   |
|    3 |      3 |   0 | r0c3    | U   | U   | L   | L   |
|    4 |      0 |   1 | r1c0    | L   | L   | U   | L   |
|    5 |      1 |   1 | r1c1    | U   | L   | U   | L   |
|    6 |      2 |   1 | r1c2    | L   | U   | U   | L   |
|    7 |      3 |   1 | r1c3    | U   | U   | U   | L   |
|    8 |      0 |   2 | r2c0    | L   | L   | L   | U   |
|    9 |      1 |   2 | r2c1    | U   | L   | L   | U   |
|   10 |      2 |   2 | r2c2    | L   | U   | L   | U   |
|   11 |      3 |   2 | r2c3    | U   | U   | L   | U   |
|   12 |      0 |   3 | r3c0    | L   | L   | U   | U   |
|   13 |      1 |   3 | r3c1    | U   | L   | U   | U   |
|   14 |      2 |   3 | r3c2    | L   | U   | U   | U   |
|   15 |      3 |   3 | r3c3    | U   | U   | U   | U   |

The atlas, each cell as its index and its corners NW NE / SW SE:

```text
      col 0     col 1     col 2     col 3
row 0   0 LL/LL   1 UL/LL   2 LU/LL   3 UU/LL
row 1   4 LL/UL   5 UL/UL   6 LU/UL   7 UU/UL
row 2   8 LL/LU   9 UL/LU  10 LU/LU  11 UU/LU
row 3  12 LL/UU  13 UL/UU  14 LU/UU  15 UU/UU
```

The pack exports `cornersOf(index)`, `CORNER16_TABLE` and `corner16Grid(tileSize)`, which this table is computed from.

## Generation

Only on a route that qualifies ([above](#generation-is-refused-until-a-route-qualifies)). One `tiles:atlas` call (role `image`) with a template reference: the table above drawn in flat dark grey `#404040` for the lower terrain and light grey `#c0c0c0` for the upper. The prompt names both terrains and the profile's palette. The image is scaled to fit `4 * tileSize` square, centred, and the profile's alpha and colour rule are applied.

## Checks

| Check                    | Mode  | Judges                                                             |
| ------------------------ | ----- | ------------------------------------------------------------------ |
| `tiles:grid`             | exact | The sheet is its grid's size, no cell empty that the layout needs. |
| `tiles:class-uniformity` | exact | Tiles sharing a side's corner labels share that edge.              |
| `tiles:corners`          | exact | Each cell's four corners are its corner-16 table entry's.          |
| `tiles:seam-quality`     | model | The seams look continuous and the pure tiles wrap.                 |
| `tiles:palette`          | exact | Under a palette rule, every visible pixel is a palette colour.     |
| `tiles:in-cell`          | exact | Each object of a `tiles:objects` sheet sits inside its own cell.   |

### `tiles:grid`

Exact, free, and it filters. One check for every kind: a `tiles:terrain` sheet is held to 4 × 4 cells of `tileSize`, a `tiles:objects` sheet to 3 × 3, a `tiles:sheet` to the grid its `output.fields` record. The sheet must be exactly its grid's size, no cell its layout's autotile table needs may be empty, and on a `tiles:objects` sheet no cell may be empty. A cell is empty when no pixel has alpha at or above the profile's alpha threshold. Reasons:

- a wrong size: `the sheet is 60 × 60, not 64 × 64 (4 × 4 cells of 16 × 16 px)`;
- an empty cell, one reason each: `cell r1c1 is empty: no pixel at alpha 1 or above`;
- passing: `the sheet is 4 × 4 cells of 16 × 16 px (64 × 64), no cell empty`;
- passing, when the empty cells are not needed (for example under `none`), with the empty cells kept: `the sheet is 3 × 2 cells of 8 × 8 px (30 × 20); cells r1c2 are empty and kept as empty`.

### `tiles:class-uniformity`

Exact, free, and it filters. Tiles that meet along the same kind of edge must have the same edge, or the set shows seams when placed. A class is a side and the corner-label pair along it, read along the side: north NW NE, south SW SE, west NW SW, east NE SE. Tiles 1, 5, 9 and 13 are the class (north, `UL`).

The outermost 1-px strip of each tile on a side is compared byte-exact as RGBA with the others of its class. The strip most of the class shares wins; on a tie the strip held by the lowest index wins. Each tile off the winning strip fails, naming the cell, the tile, the side and the class: `cell r1c1 (tile 5): its north strip differs from its class (north, UL) in 3 px`.

It applies only when the profile's resolved colour rule is `palette`, since only then are colours exact. Otherwise it passes with a reason starting `skipped:` that says why. On a sheet of the wrong size it also passes as `skipped:`, because `tiles:grid` reports that.

The pixel-art spike ([decisions](../../docs/decisions.md#generated-tile-sheets-object-tiles-qualify-a-larger-autotile-layout-does-not-691)) held the 47-tile blob layout to this rule on real routes, and no route kept it: most edge strips of every sheet were off their class. Here it is proven on the scripted provider.

### `tiles:corners`

Exact, free, and it filters, under every colour rule. Each cell of a `tiles:terrain` sheet must draw the corners its table entry gives it ([the table](#autotile-layouts)): tile 1, cell `r0c1`, is the upper terrain in its NW corner only. Without it a sheet whose cells are in the wrong places passes, and a Godot tile set built from it paints the wrong tile at each terrain boundary.

The two terrains are read from the sheet, with no model call. Each cell has four corner patches, squares of a quarter tile (`max(1, floor(tileSize / 4))` px) at its corners; pixels below alpha 128 are not counted. The patches' mean colours fall into two clusters (2-means, seeded with the farthest pair), and the lower terrain is the cluster that tile 0 (all lower) holds more of and tile 15 (all upper) less of. So a sheet drawn with the two terrains reversed everywhere is not caught: the check cannot tell which colour the spec named the upper, and such a sheet reads as in table order. Each counted pixel of a patch goes to the nearer terrain, and the corner is that terrain when at least 0.7 of its pixels are (`CORNER_SHARE`); otherwise it is mixed (`?`), or empty (`-`) when no pixel counts. The share was set from a labelled synthetic set built in code: correct sheets of textured terrains with uneven boundaries pass, and sheets with two cells swapped or one cell turned fail ([decisions](../../docs/decisions.md#a-corner-16-sheet-is-held-to-its-table-787)).

One reason per cell whose corners differ, naming it with the corners expected and found: `cell r0c1 (tile 1): corners expected NW U, NE L, SW L, SE L; found NW L, NE U, SW L, SE L (U upper, L lower, ? mixed, - empty)`. On a sheet of the wrong size it passes as `skipped:`, as `tiles:grid` reports it. A run keeps making each candidate it was asked for, so a filtered sheet does not stop the next one from passing.

### `tiles:palette`

Exact, free, and it filters, on generated kinds (`tiles:objects`), not on `tiles:sheet` imports, whose colours are kept as the supplier made them. Under a palette colour rule, every pixel at or above the profile's alpha threshold must be one of the palette's colours: the profile's `style.color.palette`, else the bible's. A failing reason counts the pixels and colours off it: `12 px in 3 colours are off the palette, for example #ff0000, ...`. Under the full colour rule, or with no palette, it passes with a reason starting `skipped:`. A generated sheet is snapped to the palette, so it fails only when the profile's palette and the one it was snapped to differ.

### `tiles:in-cell`

Exact, free, and it filters, on `tiles:objects`. No pixel at or above the alpha threshold may sit on a cell's outermost 1-px ring, where the grid would cut an object, and each cell's object must cover at least 5% of the cell. One reason per problem: `cell r2c1: 6 px on the cell's edge, so the grid cuts its object`. On a sheet of the wrong size it passes as `skipped:`, as `tiles:grid` reports it.

### `tiles:seam-quality`

A model check, advisory. One boolean decision (operation `tiles:seams`, role `decisions`) over two images: the atlas, and a wrap preview of the two pure tiles (0, all lower; 15, all upper) each repeated 2 × 2. The pack ships no stability entry, so its reasons are advisory (`shadow`) and never filter, until a measured stability entry qualifies it ([QA checks](../../docs/extensions.md#qa-checks)).

## Changing one tile

Mark the tile's cell with `request-change`, using `cellBox(grid, cell)` (`x = margin + column * (cellWidth + spacing)`, `y = margin + row * (cellHeight + spacing)`, `w = cellWidth`, `h = cellHeight`). Tile 5 is cell `r1c1`; at `tileSize` 16 its box is `16,16,16,16`:

```sh
assetgrove request-change <address> --region "16,16,16,16 : the dirt looks too green at the corners"
```

The edit runs the kind's exact checks, and a failing edit is filtered.

## Routing

Settings `routes["tiles:atlas"]`, `routes["tiles:objects"]`, `routes["tiles:seams"]` and `routes["tiles:labels"]` choose the route. Without them the roles `image`, `decisions` and `vision` do; a generated sheet's stage is refused without a route for `tiles:labels`. `tiles:objects` is qualified on `openai/gpt-image-2` and `bfl/flux-2-pro` at 1024x1024; on another model it runs, and its exact checks filter what does not hold the grid.

## Limits

This pack generates two shapes: the corner-16 terrain set, refused until a route qualifies, and nine object tiles on a 3 × 3 grid. No larger autotile layout is generated, since no route holds one; the other layouts, `none` and any margin or spacing are imported, recorded and addressed but not generated. Two terrains per set. Square tiles. Sets of more than two terrains are not made by this pack.

## Development

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm check
pnpm test
```

The tests use the scripted provider and never call a model.

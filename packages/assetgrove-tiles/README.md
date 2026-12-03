# @clockgrove/assetgrove-tiles

The tiles pack for Assetgrove: tile sheets as assets. A corner-16 terrain tile set between two terrains, made as one atlas image and checked for its grid and its seams, and a bought or hand-drawn sheet in a published autotile layout (corner-16, blob-47, side-16, corner-16-2x2) imported by cell with its origin on record.

## Extension API

The package declares `"assetgrove": { "api": 3 }` and a peer range on `@clockgrove/assetgrove`. It declares, as extension `tiles`, the kind `tiles:terrain` with its operations `tiles:atlas` and `tiles:seams` and its three checks, and the kind `tiles:sheet`, which is imported and has the one check `tiles:grid`.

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

## The `tiles:sheet` kind: a bought or hand-drawn sheet

A sheet someone bought or drew is imported, not generated: `assetgrove import --spec <spec.json>` takes it in by cell, with its bytes as given (no background removal, no repacking, no re-encoding), and stages it as candidate `c1` of a run that `pick` takes. It makes no model call and spends nothing.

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
- The kind's exact check, `tiles:grid`, runs on the sheet as on a generated one, and a failing one refuses the import (exit 2). Empty cells are kept as empty: the candidate's `fields.emptyCells` lists their addresses, and an empty cell the layout's autotile table needs fails the check.
- `output.fields` are `{ layout, grid, emptyCells }`, with `terrains` when given and `autotile` when the layout has one. The target profile's `kinds["tiles:sheet"]` block is optional and holds only core's `layout` and `values`.
- `stage` of a `tiles:sheet` spec is refused at plan (exit 2 `invalid_input`).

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

One `tiles:atlas` call (role `image`) with a template reference: the table above drawn in flat dark grey `#404040` for the lower terrain and light grey `#c0c0c0` for the upper. The prompt names both terrains and the profile's palette. The image is scaled to fit `4 * tileSize` square, centred, and the profile's alpha and colour rule are applied.

## Checks

| Check                    | Mode  | Judges                                                             |
| ------------------------ | ----- | ------------------------------------------------------------------ |
| `tiles:grid`             | exact | The sheet is its grid's size, no cell empty that the layout needs. |
| `tiles:class-uniformity` | exact | Tiles sharing a side's corner labels share that edge.              |
| `tiles:seam-quality`     | model | The seams look continuous and the pure tiles wrap.                 |

### `tiles:grid`

Exact, free, and it filters. One check for both kinds: a `tiles:terrain` sheet is held to 4 × 4 cells of `tileSize`, a `tiles:sheet` to the grid its `output.fields` record. The sheet must be exactly its grid's size, and no cell its layout's autotile table needs may be empty. A cell is empty when no pixel has alpha at or above the profile's alpha threshold. Reasons:

- a wrong size: `the sheet is 60 × 60, not 64 × 64 (4 × 4 cells of 16 × 16 px)`;
- an empty cell, one reason each: `cell r1c1 is empty: no pixel at alpha 1 or above`;
- passing: `the sheet is 4 × 4 cells of 16 × 16 px (64 × 64), no cell empty`;
- passing, when the empty cells are not needed (for example under `none`), with the empty cells kept: `the sheet is 3 × 2 cells of 8 × 8 px (30 × 20); cells r1c2 are empty and kept as empty`.

### `tiles:class-uniformity`

Exact, free, and it filters. Tiles that meet along the same kind of edge must have the same edge, or the set shows seams when placed. A class is a side and the corner-label pair along it, read along the side: north NW NE, south SW SE, west NW SW, east NE SE. Tiles 1, 5, 9 and 13 are the class (north, `UL`).

The outermost 1-px strip of each tile on a side is compared byte-exact as RGBA with the others of its class. The strip most of the class shares wins; on a tie the strip held by the lowest index wins. Each tile off the winning strip fails, naming the cell, the tile, the side and the class: `cell r1c1 (tile 5): its north strip differs from its class (north, UL) in 3 px`.

It applies only when the profile's resolved colour rule is `palette`, since only then are colours exact. Otherwise it passes with a reason starting `skipped:` that says why. On a sheet of the wrong size it also passes as `skipped:`, because `tiles:grid` reports that.

Whether this check filters well on real routes is for a later pixel-art spike to decide. Here it is proven on the scripted provider.

### `tiles:seam-quality`

A model check, advisory. One boolean decision (operation `tiles:seams`, role `decisions`) over two images: the atlas, and a wrap preview of the two pure tiles (0, all lower; 15, all upper) each repeated 2 × 2. The pack ships no stability entry, so its reasons are advisory (`shadow`) and never filter, until a measured stability entry qualifies it ([QA checks](../../docs/extensions.md#qa-checks)).

## Changing one tile

Mark the tile's cell with `request-change`, using `cellBox(grid, cell)` (`x = margin + column * (cellWidth + spacing)`, `y = margin + row * (cellHeight + spacing)`, `w = cellWidth`, `h = cellHeight`). Tile 5 is cell `r1c1`; at `tileSize` 16 its box is `16,16,16,16`:

```sh
assetgrove request-change <address> --region "16,16,16,16 : the dirt looks too green at the corners"
```

The edit runs the kind's exact checks, and a failing edit is filtered.

## Routing

Settings `routes["tiles:atlas"]` and `routes["tiles:seams"]` choose the route. Without them the roles `image` and `decisions` do.

## Limits

This pack generates the corner-16 layout only; the other layouts, `none` and any margin or spacing are imported, recorded and addressed but not generated. Two terrains per set. Square tiles. Sets of more than two terrains are not made by this pack.

## Development

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm check
pnpm test
```

The tests use the scripted provider and never call a model.

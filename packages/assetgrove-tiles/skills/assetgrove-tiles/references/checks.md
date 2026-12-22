# The checks, and changing one tile

Read this when a sheet failed a check, or to change one tile of a picked sheet.

## How to read a failure

Exact checks are free and filter. A check that does not apply passes with a reason starting `skipped:`. A failed image fails again: stage again for a generated sheet, or fix the file or spec of an imported one.

## Grid and corners

- **`tiles:grid`**, every kind. The sheet must be exactly its grid's size, and no cell the layout's table needs may be empty; on `tiles:objects` no cell may be empty. A cell is empty when no pixel reaches the profile's alpha threshold. One reason for a wrong size (`the sheet is 60 × 60, not 64 × 64 (4 × 4 cells of 16 × 16 px)`), or one per empty cell (`cell r1c1 is empty: ...`). Do not retry the same image.
- **`tiles:class-uniformity`**, `tiles:terrain`. A class is a side and its corner-label pair: north NW NE, south SW SE, west NW SW, east NE SE. Each tile's outermost 1-px strip on that side is compared byte-exact as RGBA within its class; the strip most of the class shares wins, ties to the lowest index. A failing reason names the cell, tile, side and class. It is skipped unless the resolved colour rule is `palette`, on a wrong-size sheet, and on layouts other than `corner-16`.
- **`tiles:corners`**, `tiles:terrain`, every colour rule. Each cell's corners must be its table entry's. It reads the terrains from the sheet. Quarter-tile corner patches (`max(1, floor(tileSize / 4))` px) fall into two colour clusters, ignoring pixels below alpha 128. The lower terrain is the cluster tile 0 holds more of. A corner is a terrain when at least 0.7 of its pixels are nearer it; else mixed (`?`), or empty (`-`). A sheet with the two terrains swapped everywhere reads as correct. A failure means a cell was changed (by hand or `request-change`): undo that change. Skipped on a wrong-size sheet or another layout.

## Colour, objects, animation and seams

- **`tiles:palette`**, `tiles:terrain` and `tiles:objects`. Under a palette rule, every pixel at or above the alpha threshold must be a colour of the profile's `style.color.palette`, else the bible's. Skipped under the full rule or with no palette.
- **`tiles:in-cell`**, `tiles:objects`. No visible pixel may sit on a cell's outermost 1-px ring, and each object must cover at least 5% of its cell. Stage again rather than editing: usually one object is too large or off centre.
- **`tiles:animation`**, a `tiles:sheet` with `fields.animations`. See [animated tiles](import-sheet.md#animated-tiles).
- **`tiles:seam-quality`**, `tiles:terrain`. One boolean model decision (operation `tiles:seams`, role `decisions`) over the atlas and a 2 × 2 wrap preview of the pure tiles (on corner-16, 0 and 15). It is advisory (`shadow`) and never filters. Treat its reasons as a prompt for a person.

## Change one tile

Mark the tile's cell with `request-change`, its box from `cellBox(grid, cell)`: `x`, `y` as [the grid](terrain.md#cells-and-the-autotile-table) gives them, `w = cellWidth`, `h = cellHeight`. Tile 5 is cell `r1c1`; at `tileSize` 16 its box is `16,16,16,16`:

```sh
assetgrove request-change <address> --region "16,16,16,16 : the dirt looks too green at the corners"
```

The edit runs the kind's exact checks, and a failing edit is filtered.

<img src="https://media.githubusercontent.com/media/clockgrove/assetgrove/main/docs/img/icon.png" alt="Assetgrove logo" width="96">

# @clockgrove/assetgrove-tiles

[![npm](https://img.shields.io/npm/v/@clockgrove/assetgrove-tiles)](https://www.npmjs.com/package/@clockgrove/assetgrove-tiles)
[![Downloads](https://img.shields.io/npm/dm/@clockgrove/assetgrove-tiles)](https://www.npmjs.com/package/@clockgrove/assetgrove-tiles)
[![CI](https://github.com/clockgrove/assetgrove/actions/workflows/ci.yml/badge.svg)](https://github.com/clockgrove/assetgrove/actions/workflows/ci.yml)
[![Node](https://img.shields.io/node/v/@clockgrove/assetgrove-tiles)](https://www.npmjs.com/package/@clockgrove/assetgrove-tiles)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/clockgrove/assetgrove/blob/main/LICENSE)

After settings approval, `extensions add tiles` copies the installed pack’s `assetgrove-tiles` skill into `.agents/skills` and `.claude/skills` alongside the core skills from `init`. If the person confirms in a terminal, repeat `extensions add tiles` to install the skill. Repeat after updates. It replaces local edits to the packaged files.

Tile sheets as assets: generated autotile terrain sets, object tiles, and imported bought or hand-drawn sheets.

> Pre-1.0: this is a release candidate (1.0.0-rc.N on the `next` dist-tag). It may change before 1.0.

## Quick start

Requirements: Node 26 or later, a project that uses [`@clockgrove/assetgrove`](https://www.npmjs.com/package/@clockgrove/assetgrove) (a peer dependency), and a provider key for paid generation.

```sh
npm install -D --save-exact @clockgrove/assetgrove@next @clockgrove/assetgrove-tiles@next
```

List the pack under `extensions` in the developer settings:

```json
{ "extensions": ["@clockgrove/assetgrove-tiles"] }
```

Or let core install it and propose listing it: `npx assetgrove extensions add tiles`.

Set up Claude Code and the MCP server. This registers `npx assetgrove mcp` (which serves every command, and this pack's kinds, as MCP tools) at user scope with your key in its `env`:

```sh
npx assetgrove keys --harness claude-code --providers vercel-ai-gateway
```

Restart Claude Code, then ask it to plan an asset of the kind below. The pack's `assetgrove-tiles` skill ([SKILL.md](https://github.com/clockgrove/assetgrove/blob/main/packages/assetgrove-tiles/skills/assetgrove-tiles/SKILL.md)) tells the agent how. More in the [quick start](https://github.com/clockgrove/assetgrove/blob/main/docs/quick-start.md) and [keys](https://github.com/clockgrove/assetgrove/blob/main/docs/keys.md).

## What is in the box

What is in the box: three kinds, seven checks, four operations and the `assetgrove-tiles` skill.

| Kind            | What                                                                                                      | Made by                 |
| --------------- | --------------------------------------------------------------------------------------------------------- | ----------------------- |
| `tiles:terrain` | A terrain set between two terrains, in an autotile layout, composed from two generated seamless textures. | `plan`, `stage`, `pick` |
| `tiles:objects` | Nine unrelated object tiles on a 3 × 3 grid, held to the grid and the palette.                            | `plan`, `stage`, `pick` |
| `tiles:sheet`   | A bought or hand-drawn sheet, imported by cell with its origin on record.                                 | `import`, `pick`        |

Any sheet can carry cell labels (kind, walkable, draw order) that a model proposes and a person confirms.

## The `tiles:terrain` kind

The spec names the two terrains:

```json
{
  "kind": "tiles:terrain",
  "assetId": "grass-dirt",
  "fields": { "terrains": { "lower": "dirt", "upper": "grass" } }
}
```

The target profile needs a `kinds["tiles:terrain"]` block. `tileSize` is the side of one square tile in whole pixels; `layout` is optional, as for any kind.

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

| Spec field          | Values                                                                                     | Default     |
| ------------------- | ------------------------------------------------------------------------------------------ | ----------- |
| `fields.terrains`   | `{ lower, upper }`, both required.                                                         |             |
| `fields.layout`     | `corner-16`, `blob-47`, `side-16`, `corner-16-2x2` (see Autotile layouts below).           | `corner-16` |
| `fields.transition` | `hard` (each pixel one terrain), `soft` (a blend), `ragged` (a seeded, wobbling boundary). | `hard`      |

The sheet is the layout's grid of `tileSize` cells, with no margin or spacing. A missing profile block or an invalid spec exits 2 `invalid_input` at plan. `output.fields` are `{ layout, grid, terrains, autotile }`.

## The `tiles:objects` kind

Nine object tiles (a crate, a pot, a bush) for a top-down or isometric game, drawn in one call. The spec names exactly nine objects, top left first, row by row:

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

The profile needs `{ "kinds": { "tiles:objects": { "tileSize": 16 } } }`. Another object count, or no block, exits 2 at plan.

- One `tiles:objects` call (role `image`) draws the objects on a flat `#ff00ff` background, in the bible's palette and style.
- Pixels within RGB distance 64 of the border's median colour become transparent. The image is fitted to `3 * tileSize` square, and the profile's alpha and colour rule are applied.
- The sheet is 3 × 3 cells, layout `none`. `output.fields` are `{ layout, grid, objects }`.

This shape is qualified to hold its grid on `bfl/flux-2-pro` ([decisions](https://github.com/clockgrove/assetgrove/blob/main/docs/decisions/tiles.md#generated-tile-sheets-object-tiles-qualify-a-larger-autotile-layout-does-not)). On another model it runs, and the exact checks filter sheets that miss the grid.

## The `tiles:sheet` kind: a bought or hand-drawn sheet

`npx assetgrove import --spec <spec.json>` takes a sheet in by cell, with its bytes as given. It stages candidate `c1` of a run for `pick`. It makes no model call unless `--propose-labels` asks for cell labels (below).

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
npx assetgrove import --sheet meadow.png --spec meadow-sheet.json --profile profile.json \
  --origin origin.json --tool "the shop's download" --digital-source-type digitalCreation --asset meadow
```

| Spec field          | What                                                                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `fields.grid`       | `cellWidth`, `cellHeight`, and `margin` and `spacing` (default 0), in whole pixels. Columns and rows are as many whole cells as fit. |
| `fields.layout`     | A layout name, or `none` for a plain grid.                                                                                           |
| `fields.terrains`   | Optional `{ lower, upper }`, recorded as given.                                                                                      |
| `fields.animations` | Optional animated tiles: `[{ "frames": ["r0c0", "r0c1", "r0c2"], "durationMs": 150 }]`, base tile first, at least two frames.        |
| `fields.cellLabels` | Optional, confirmed cell labels (below).                                                                                             |

- **No grid stated.** The import reads the grid from the sheet's gutters, stages nothing, and exits 2 with it in `fields.read.grid`. State it in the spec and import again. A sheet with no gutters must be stated.
- **No layout stated.** When the grid fits one or more terrain layouts, the import exits 2 with them in `fields.read.layouts`. State one, or `none`, and import again. A grid that fits none imports as `none`.
- **Origin.** `--origin` is required. `human-made` needs authorship `evidence`. Only `third-party` needs a supplier (`source`), purchase `evidence` and licence `terms` ([declared origins](https://github.com/clockgrove/assetgrove/blob/main/docs/sheet-import.md#declared-origins)). Pick, adopt and deliver enforce the terms.
- **Checks.** `tiles:grid` and `tiles:animation` run; a failure refuses the import (exit 2). Empty cells are kept and listed in `fields.emptyCells`, unless the layout's autotile table needs them. `tiles:palette` does not run: a bought sheet keeps its colours.
- **Animations** are refused on a layout with an autotile table, on a frame off the grid or used twice, and on a loop whose last frame jumps from the first beyond core's `qa.loopSeam` bound.
- `output.fields` are `{ layout, grid, emptyCells }`, plus `terrains`, `autotile` and `animations` when present. `stage` of a `tiles:sheet` spec exits 2.

### Cell labels

A cell can carry a kind, whether it is walkable, and whether it draws above or below characters. A person confirms them by stating them in the spec as `fields.cellLabels`:

```json
{
  "cellLabels": {
    "grid": { "cellWidth": 16, "cellHeight": 16, "margin": 1, "spacing": 2 },
    "cells": { "r0c0": { "kind": "ground", "walkable": true, "draw": "below" } }
  }
}
```

- `kind` is one of the project's tile kinds: `tileKinds` in the nearest `.assetgrove/labels.json` at or above the `--profile` file's folder, else `ground`, `wall`, `object`, `water`. `walkable: false` blocks the cell. `draw` is `above` or `below`.
- Not every cell needs a label. A cell outside the grid, a later frame of an animated tile, or an unknown kind exits 2.
- `grid` is the grid the labels were confirmed on. A re-import keeps the labels while it matches `fields.grid`; otherwise it exits 2 and the labels must be proposed again.
- **Imported sheets.** `import --propose-labels` makes one paid `tiles:labels` call (role `vision`) once the sheet imports cleanly. It stages nothing and exits 0 with `fields.read.cellLabels` to confirm.
- **Generated sheets.** Stage proposes labels for each candidate that passes QA, written as `c<n>-tiles-terrain/labels.json` (or `c<n>-tiles-objects/labels.json`). A person confirms them with `npx assetgrove pick --run <run> --candidate c<n> --target <dir> --labels <file>`, which always needs a person's confirmation. Picked without `--labels`, the sheet has no labels.

The [Godot pack](https://github.com/clockgrove/assetgrove/blob/main/packages/assetgrove-godot/README.md)'s `godot:tile-set` writes labels as custom data and whole-cell collision.

## The sheet

A sheet is one image cut into a grid of cells. `output.fields.grid` is `{ cellWidth, cellHeight, columns, rows, margin, spacing }` in whole pixels: `margin` on every side, `spacing` between neighbouring cells.

- Cell `(column, row)` starts at `x = margin + column * (cellWidth + spacing)`, `y = margin + row * (cellHeight + spacing)`.
- The sheet is `2 * margin + columns * cellWidth + (columns - 1) * spacing` wide, likewise tall.
- A cell's address is `r<row>c<column>`, zero-based from the top left. Labels, review notes and exports use it.

## Autotile layouts

| Layout          | Grid   | Mode                | Peering bits, in order |
| --------------- | ------ | ------------------- | ---------------------- |
| `corner-16`     | 4 × 4  | `corners`           | nw ne sw se            |
| `blob-47`       | 12 × 4 | `corners-and-sides` | n ne e se s sw w nw    |
| `side-16`       | 4 × 4  | `sides`             | n e s w                |
| `corner-16-2x2` | 4 × 4  | `corners`           | nw ne sw se            |
| `none`          | any    | none                |                        |

`output.fields.autotile` records the table as `{ mode, tiles }`, one tile per cell in row-major order: `{ cell, terrain, peering, optional? }`. `terrain` and each bit are 0 (lower) or 1 (upper). `optional` marks a cell the layout may leave blank.

`blob-47`, `side-16` and `corner-16-2x2` are Godot 3's autotile templates ("3x3 minimal", "3x3 16 tiles", "2x2"). Their per-cell data comes from [TileBitTools](https://github.com/dandeliondino/tile_bit_tools)' templates (MIT), with the drawn terrain as the upper.

In `corner-16`, tile `i` sits at column `i % 4`, row `floor(i / 4)`. Its corner bits are NW 1, NE 2, SW 4, SE 8, set where the corner is the upper terrain. The [`assetgrove-tiles` skill](https://github.com/clockgrove/assetgrove/blob/main/packages/assetgrove-tiles/skills/assetgrove-tiles/SKILL.md) holds the full table.

## Generation

No model draws a terrain sheet whole; none keeps a corner-16 sheet in table order ([decisions](https://github.com/clockgrove/assetgrove/blob/main/docs/decisions/tiles.md#a-corner-16-sheet-is-held-to-its-table)). The model paints textures and the pack composes the tiles ([decisions](https://github.com/clockgrove/assetgrove/blob/main/docs/decisions/tiles.md#terrain-sets-are-composed-from-two-generated-textures)):

1. Two `tiles:texture` calls (role `image`) paint a seamless texture of each terrain, scaled to cover `tileSize` square.
2. `composeSheet` blends the two textures in each cell through a mask built from the cell's autotile entry, shaped by the transition.
3. The profile's alpha and colour rule are applied.

Tiles that share a side's labels share that edge exactly, except in `side-16`, whose edges differ at concave corners. The candidate's provenance holds both texture calls and a `tiles:compose` step. The textures are written beside it as `c<n>-tiles-terrain/lower.png` and `upper.png`, so composing them again gives the sheet byte for byte.

## Checks

| Check                    | Mode  | Runs on                          | Judges                                                                          |
| ------------------------ | ----- | -------------------------------- | ------------------------------------------------------------------------------- |
| `tiles:grid`             | exact | every kind                       | The sheet is its grid's size; no cell the layout needs is empty.                |
| `tiles:class-uniformity` | exact | `tiles:terrain`                  | Tiles sharing a side's corner labels share that edge (palette rule, corner-16). |
| `tiles:corners`          | exact | `tiles:terrain`                  | Each cell's corners match its corner-16 table entry.                            |
| `tiles:palette`          | exact | `tiles:terrain`, `tiles:objects` | Under a palette rule, every visible pixel is a palette colour.                  |
| `tiles:in-cell`          | exact | `tiles:objects`                  | Each object stays off its cell's edge and covers at least 5% of it.             |
| `tiles:animation`        | exact | `tiles:sheet`                    | Declared frames are distinct grid cells and the loop closes.                    |
| `tiles:seam-quality`     | model | `tiles:terrain`                  | The seams look continuous and the pure tiles wrap.                              |

Exact checks are free and filter. A check that does not apply passes with a reason starting `skipped:`. `tiles:seam-quality` is advisory and never filters, as the pack ships no stability entry ([QA checks](https://github.com/clockgrove/assetgrove/blob/main/docs/extensions.md#qa-checks)). The skill gives each check's rule and reasons.

## Changing one tile

Mark the tile's cell with `request-change` on the tile set's address (here `asset://my-game/meadow-terrain`) and its box, from `cellBox(grid, cell)`. Tile 5 is cell `r1c1`; at `tileSize` 16 its box is `16,16,16,16`:

```sh
npx assetgrove request-change asset://my-game/meadow-terrain --region "16,16,16,16 : the dirt looks too green at the corners"
```

The edit runs the kind's exact checks, and a failing edit is filtered.

## Routing

| Operation       | Setting                   | Role without it |
| --------------- | ------------------------- | --------------- |
| `tiles:texture` | `routes["tiles:texture"]` | `image`         |
| `tiles:objects` | `routes["tiles:objects"]` | `image`         |
| `tiles:seams`   | `routes["tiles:seams"]`   | `decisions`     |
| `tiles:labels`  | `routes["tiles:labels"]`  | `vision`        |

Stage of a generated sheet exits 2 when an operation it plans has no route.

## Limits

- Terrain sets have two terrains and square tiles.
- `tiles:corners` and `tiles:class-uniformity` judge only `corner-16`.
- Grids with margin or spacing are imported, not generated. The only generated `none` sheet is `tiles:objects`' 3 × 3.
- Object sheets are nine tiles on 3 × 3.

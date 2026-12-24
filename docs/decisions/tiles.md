# Tile sheets and terrain

## Generated tile sheets: object tiles qualify, a larger autotile layout does not

A route qualifies to draw a tile sheet that holds a grid and a palette (16 px pixel-art cells, a 16-colour palette) for a shape when at least 6 of 8 sheets pass every check, a bar fixed before any call.

- **Checks.** `tiles:grid` and the palette on every sheet. Object tiles also get `tiles:in-cell`: no pixel on a cell's outer ring, and each object covers at least 5% of its cell (`MIN_COVER`). The 47-tile blob gets class uniformity.
- **Result.** 3 × 3 object sheets passed 7 of 8 on `openai/gpt-image-2` and 6 of 8 on `bfl/flux-2-pro`. The blob failed its first 3 on both: the models ignored the template's cells.

**What ships.** The tiles pack generates object tiles as `tiles:objects` on the `image` role. A sheet holds 9 objects in 3 × 3 cells of the profile's `tileSize`, layout `none`. It is filtered by `tiles:grid`, `tiles:palette` and `tiles:in-cell`. No larger autotile layout is generated.

**`tiles:palette` runs on generated kinds only.** A `tiles:sheet` import keeps its pixels and runs only the grid and empty-cell checks: a bought sheet's colours are the developer's choice.

## A corner-16 sheet is held to its table

A Godot tile set built from a `tiles:terrain` sheet with its cells out of order paints the wrong tile at each terrain boundary. So the order is checked.

**The rule.** `tiles:corners` (packages/assetgrove-tiles) judges each cell's four corners against its corner-16 table entry, with no model call, under every colour rule. It filters by default.

- It reads the two terrains from the sheet: the mean colours of each cell's four corner patches, split into two clusters. The lower terrain is the one tile 0 holds more of. So a sheet with the terrains swapped everywhere passes; a test pins this.
- A corner is a terrain when at least `CORNER_SHARE`, 0.7, of its patch is nearer that terrain's colour, else mixed. A wrong cell is named with its address and the corners expected and found.
- On the labelled set in `packages/assetgrove-tiles/test/helpers/corner-set.ts`, correct sheets read every corner at 0.875 or more. A share must be above 0.5, so 0.7 sits midway.

**Measured:** 8 one-call sheets on `openai/gpt-image-2` had 1 to 3 of 16 cells right, and every one fails. So `tiles:terrain` composes its sheet instead ([next rule](#terrain-sets-are-composed-from-two-generated-textures)).

## Terrain sets are composed from two generated textures

No route draws a 16-cell table in order, but image models paint seamless textures well. So `tiles:terrain` asks the `image` route for two textures (operation `tiles:texture`, no reference image), and the pack composes the cells.

- **The composition.** Each cell blends the two textures through a mask built from its autotile entry. The mask interpolates the upper terrain's weight over a 3 × 3 grid of control values. Corner mode takes the corners (bilinear), side mode the sides and centre, corners-and-sides all nine.
- A side's edge pixels depend only on that side's control values. So in the corner layouts and `blob-47`, a tile placed by its labels continues its neighbour. In `side-16`, edges with the same label differ at concave corners.
- So a composed corner-16 sheet passes `tiles:corners`, and `tiles:class-uniformity` under a palette rule, by construction, for every transition. The pack's tests prove it at 4, 16 and 32 px.
- The same masks compose `blob-47`, `side-16` and `corner-16-2x2` (spec `fields.layout`); the corner checks pass those as `skipped:`.
- The blend is per-pixel arithmetic, the rest core's raster helpers: no image library is added.
- **The record.** The provenance holds both texture calls and a `tiles:compose` step with every parameter and pixel hash. The textures are written beside the candidate (`c<n>-tiles-terrain/lower.png`, `upper.png`), so a test recomposes the sheet byte for byte.

## Terrain sets measured live

Measured with three neutral terrain pairs, two candidates each, on `openai/gpt-image-2`: every sheet had all 16 cells right and passed the exact checks. A texture that does not wrap shows a seam in every cell, left to the advisory `tiles:seam-quality` and the person picking.

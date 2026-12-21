# Terrain sets: how they are made and addressed

Read this to judge or explain a terrain set, or to work with its cells, autotile table or record.

## Transitions

- `hard` (default): each pixel is one terrain; the one for pixel art.
- `soft`: a smoothstep blend between weights 0.3 and 0.7.
- `ragged`: as `hard`, with the boundary moved by up to 0.12 by a seeded wobble that repeats every tile.

## How a set is composed

No model draws the sheet. Each texture call paints one terrain's seamless texture, scaled to cover `tileSize` square. The pack blends the two textures in each cell through a mask, then applies the profile's alpha and colour rule. The mask interpolates a 3 × 3 grid of control values (corners, side midpoints, centre) taken from the cell's autotile entry:

- `corners`: the corners are the entry's, the rest their means.
- `sides`: the sides and centre are the entry's; a corner is upper only when both its sides are.
- `corners-and-sides`: all nine are the entry's.

So tiles sharing a side's labels share that edge exactly, and a sheet passes `tiles:corners` and `tiles:class-uniformity` by construction. `side-16` is the exception: its corners come from the two sides that meet there, so edges with the same side label differ at concave corners.

Plan holds two `tiles:texture` calls (role `image`), one `tiles:seams` (role `decisions`) and one `tiles:labels` (role `vision`) per candidate. An operation with no route exits 2. Settings may route them alone: `routes["tiles:texture"]`, `routes["tiles:seams"]` and `routes["tiles:labels"]`.

## The record

The candidate's provenance holds both texture calls and a `tiles:compose` step (layout, grid, tile size, transition, seed, the masks, the style, the textures' pixel hashes). The textures are written beside it as `c<n>-tiles-terrain/lower.png` and `upper.png`. If a set looks wrong, judge the textures: stage again, or change the bible's style notes, rather than editing cells.

`output.fields` are `{ layout, grid, terrains, autotile }`.

## Cells and the autotile table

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

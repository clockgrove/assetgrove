# Tile sheets: `godot:tile-set`

Read this to hand a tile sheet off as a Godot `TileSet`, with its terrains, animated tiles, walkable cells and collision.

## Options

`godot:tile-set` hands off any tile sheet as a Godot `TileSet`: an asset whose record carries `output.fields.layout` and `output.fields.grid` (`cellWidth`, `cellHeight`, `columns`, `rows`, `margin`, `spacing`). A layout is any name. Options: `project`, `resource` (default `{assetId}.tres`) and `import` (a new atlas only).

```json
{ "preset": "godot:tile-set", "options": { "resource": "tiles/{assetId}.tres" } }
```

## Grid

The atlas source's region size is the cell size (cells need not be square), its margins the grid's margin, its separation the spacing. The atlas must be exactly `2 × margin + columns × cellWidth + (columns − 1) × spacing` wide, likewise high. A bad grid or no layout exits 2.

## Terrain

A record with `output.fields.autotile` gets one terrain set between the spec's `fields.terrains`: terrain 0 the lower, 1 the upper. `autotile` holds `mode` and, per cell, `cell` (`r<row>c<column>`), centre `terrain` (0 or 1) and `peering` bits. A malformed `autotile` exits 2. A record without it (`none`) gets plain tiles. Modes map as:

- `corners`: Match Corners (`nw ne sw se`);
- `sides`: Match Sides (`n e s w`);
- `corners-and-sides`: Match Corners and Sides (all eight).

A `corner-16` record without `autotile` is read as the corner-16 table of 4 × 4 tiles. Tile `i` sits at column `i % 4`, row `floor(i / 4)`. Its corner bits, NW 1, NE 2, SW 4 and SE 8, are set where the corner is the upper terrain. Its centre is upper only when all four corners are. Without a grid its cells are its `output.fields.tileSize`, else the profile's `kinds["tiles:terrain"].tileSize`.

## Animated tiles

`output.fields.animations` (`[{ "frames": ["r0c0", "r0c1"], "durationMs": 150 }]`) make one animated tile each on the first frame cell, with no tile on the other frame cells. Frames must run as Godot lays them: left to right along a row, or wrapping onto the rows below at one width (one: a column). Anything else, or animations on a sheet with terrain data, exits 2.

## An existing TileSet

Only the atlas source whose texture is the asset's atlas changes (a new one at the next source id when there is none). Its texture, region size, margins, separation and tiles change; a missing tile is created. Every other source, terrain set, physics, navigation and custom-data layer, alternative tile and the `tile_size` stay.

- The preset never removes a tile. An owned tile outside the sheet's cells (a smaller grid, say) is a `conflict:`, and nothing is written.
- Only a tile the sheet declares animated has its animation changed. A plain tile from an earlier hand-off on a new animation's later frame cell is a `conflict:`: delete it in Godot's TileSet editor and hand off again. An animated tile the sheet now declares plain is a `conflict:`: set its frame count to 1 in Godot and hand off again.
- The owned tiles use the first of these terrain sets:
  1. the set in the mode they already use;
  2. a set in that mode whose terrains 0 and 1 are named after the lower and upper terrains;
  3. a new set added after the developer's.
- A developer's terrain sets are never changed, and never reused for terrains they do not name.

## Cell labels: kind, walkable, draw order

A sheet with `fields.cellLabels` (cells by `r<row>c<column>`: an imported sheet's from its spec, a generated sheet's as confirmed with `pick --labels`) gets:

- custom data layers `kind` (string), `walkable` (bool) and `draw` (string, `above` or `below`) on every owned tile, empty for an unlabelled one;
- on a physics layer of the preset's own, one whole-cell polygon on each tile that is not walkable. The layer is added after the TileSet's others, and its physics material carries the metadata `assetgrove_godot_labels`, so a later hand-off finds it however Godot renumbers it.

The TileSet's metadata `assetgrove_godot_labels` records the layers the preset added and the tiles it blocked per sheet source. A `kind`, `walkable` or `draw` layer the preset did not add, one of its own given another type, or its physics layer holding other polygons, is a `conflict:`. A label outside the grid exits 2. A re-hand-off without labels clears the earlier ones. `draw` is data only: `z_index` is left alone.

## The check

Godot reloads the TileSet and checks it against the input: region size, margins and separation, a tile at every cell with its frames, and each tile's terrain set, centre and peering bits. A failure exits 6, naming the tile and, for a wrong bit, the neighbour.

A pixel-art profile also needs the project's texture filter set to Nearest: see [pixel art](sprite-frames.md#pixel-art).

---
name: assetgrove-tiles
description: Makes, imports and checks tile sets for a 2D game. Generates a terrain set between two terrains that tiles seamlessly and autotiles, makes sheets of nine object tiles, and brings in a bought or hand-drawn tile sheet with its grid, terrains, animated tiles, walkable cells and licence on record. Use when someone needs ground, water, wall or path tiles ("a grass to dirt tileset", "autotiles for my dungeon"), bought or drew a tileset and wants it in the game, wants to mark which tiles are walkable, or has tiles with visible seams or a wrong corner. Needs the optional @clockgrove/assetgrove-tiles pack for Assetgrove. Not for designing levels or painting maps, or for one large background picture.
license: MIT
compatibility: Needs @clockgrove/assetgrove and Node 26 or later. Generating needs a provider key; importing a sheet does not.
---

# Assetgrove for tiles

After settings approval, `extensions add tiles` copies the installed pack’s `assetgrove-tiles` skill into `.agents/skills` and `.claude/skills` alongside the core skills from `init`. If the person confirms in a terminal, repeat `extensions add tiles` to install the skill. Repeat after updates. It replaces local edits to the packaged files.

The pack adds tile kinds to Assetgrove. The `assetgrove` skill has the loop every asset follows (forecast, confirm, show, pick) and what only a person decides; load it too. `extensions` shows whether the pack is loaded; `extensions add tiles` installs it and asks the person to list it in settings.

## Which kind

| They want | Kind | Read |
| --- | --- | --- |
| Ground that blends from one terrain to another | `tiles:terrain`, generated | below, then [terrain.md](references/terrain.md) to judge or change it |
| Crates, bushes, rocks and other objects as tiles | `tiles:objects`, generated | below |
| A sheet they bought or drew in the game | `tiles:sheet`, imported free | [import-sheet.md](references/import-sheet.md) |
| Tiles marked walkable, by kind, or drawn above characters | labels on any of them | [labels.md](references/labels.md) |
| To know why a sheet failed, or fix one tile | | [checks.md](references/checks.md) |

## Make a terrain set

1. In the target profile, add the size of one square tile in whole pixels:

   ```json
   { "kinds": { "tiles:terrain": { "tileSize": 16 } } }
   ```

2. Write the spec, with the two terrains in plain words:

   ```json
   { "kind": "tiles:terrain", "assetId": "grass-dirt", "fields": { "terrains": { "lower": "dirt", "upper": "grass" } } }
   ```

   - `fields.layout`: ask which layout their engine or map tool expects. `corner-16` (default, 4 × 4), `blob-47` (12 × 4), `side-16` or `corner-16-2x2` (4 × 4). The Godot preset takes all four.
   - `fields.transition`: `hard` (default, the one for pixel art), `soft` (a smooth blend) or `ragged` (a wobbling edge that still tiles).

3. Forecast, then run `assetgrove stage --spec <spec.json> --bible <BIBLE.md> --profile <profile.json>`. A missing block or terrain exits 2 at plan.
4. Show the candidates, with any proposed [labels](references/labels.md), and let the person pick.

No model draws the sheet: two calls paint one seamless texture each, and the pack composes every tile from them, so neighbouring tiles match by construction. If a set looks wrong, judge the two textures (`lower.png`, `upper.png` beside the candidate) and stage again or change the bible's style notes. Don't edit cells.

## Make object tiles

Add `kinds["tiles:objects"]` with `tileSize` to the profile, and name exactly nine objects in cell order (top left, row by row):

```json
{ "kind": "tiles:objects", "assetId": "garden-things", "fields": { "objects": ["a wooden crate", "a clay pot", "a round bush", "a grey rock", "a tree stump", "a signpost", "a log", "a flower bed", "a lantern"] } }
```

Then stage as above. One call draws all nine on a flat `#ff00ff` background, which is cut away (pixels within RGB distance 64 of the border's median colour), and the sheet is fitted to 3 × 3 cells with the profile's alpha and colour rule. For pixel art, put the look in the bible's style notes and use a palette profile.

- Another count than nine exits 2 at plan. For more objects, make more sheets.
- The gateway defaults to Nano Banana 3. Direct OpenAI defaults to `gpt-image-2.6-sunburst`. Sunburst and Flare use high quality and PNG. On any model the grid checks filter misses.

## Gotchas

- **Don't ask for an autotile layout of objects,** or for a model to draw a whole tileset: no model held one. Terrain goes through `tiles:terrain`; anything else is bought or drawn, then imported.
- **Never guess a bought sheet's grid, layout or licence.** The import reads what it can and returns it for the person to confirm.
- **Never `stage` a `tiles:sheet` spec.** It exits 2; use `import`.
- **`tiles:seam-quality` is advice** (`shadow`). Pass its reasons on; it never rejects a sheet.
- **A pick without `--labels` carries none,** and `pick_batch` takes none, so pick a sheet with labels on its own.
- **Limits:** terrain sets have two terrains and square tiles. Grids with a margin or spacing are imported, not generated. The only generated sheet with no layout is the 3 × 3 of objects.

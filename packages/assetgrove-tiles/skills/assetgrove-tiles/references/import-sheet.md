# Import a bought or hand-drawn tile sheet

Read this to bring an existing tile sheet into the game. It is free and calls no model.

## Steps

1. Ask for the cell size, the autotile layout if any, and who drew the sheet.
2. Write the spec and the origin file, leaving unknown grid or layout details for confirmation.
3. Import. If it exits 2 with `fields.read`, show the person what was read. Once they confirm it, write it into the spec and import again.
4. Show the candidate and any warnings, then `pick`.

## The import

Import it with `assetgrove import --spec <spec.json> --sheet <file> --profile <profile.json> --origin <origin.json> --tool <name> --asset <id>`. It takes the file in by cell, bytes as given, and stages it as candidate `c1`; a person picks it. No model call, no spend.

```json
{ "kind": "tiles:sheet", "assetId": "meadow", "fields": { "layout": "blob-47", "grid": { "cellWidth": 16, "cellHeight": 16, "margin": 1, "spacing": 2 }, "terrains": { "lower": "dirt", "upper": "grass" } } }
```

- State the grid as the person gives it: `cellWidth`, `cellHeight`, and `margin` and `spacing` (default 0), whole pixels. Columns and rows follow from the image.
- If the person does not know it, leave `fields.grid` out. The import reads it from the gutters (rows and columns wholly transparent or wholly the top-left pixel's colour), stages nothing, and exits 2 with `fields.read.grid`. Show it to the person; once they confirm it, write it into the spec and import again. A sheet without gutters cannot be read: ask for the cell size.
- Declare `fields.layout` (`corner-16`, `blob-47`, `side-16`, `corner-16-2x2` or `none`). Left out, when the grid fits terrain layouts, the import exits 2 with `fields.read.layouts`. Show them; once the person says which (or `none`), write it and import again. Never pick one for them. A grid that fits none imports as `none`.
- `fields.terrains` `{ lower, upper }` is optional and recorded as given.

## Origin and empty cells

- If they drew the sheet, give `--origin` a JSON file with `kind` set to `human-made` and their account of making it as `evidence`.
- Only for `kind` `third-party`, ask for the supplier (`source`), proof of purchase (`evidence`) and licence terms (`terms`) as the person read them ([fields](https://github.com/clockgrove/assetgrove/blob/main/docs/sheet-import.md#declared-origins)). Never invent them: a use they don't allow is refused at pick (exit 7).
- `tiles:grid` runs on the import; a failure exits 2, naming the size or the empty cell. Empty cells are kept and listed in `fields.emptyCells`. One the layout's autotile table needs is refused; one it marks optional (the blank spare of `blob-47` and `corner-16-2x2`) may be empty. `tiles:palette` does not run: a bought sheet keeps its colours.

## Animated tiles

An animated tile (water, fire) is one tile with frames: `fields.animations`, `[{ "frames": ["r0c0", "r0c1", "r0c2"], "durationMs": 150 }]`, base tile first, at least two frames, `durationMs` above 0. Ask the person which cells are the frames. `tiles:animation` refuses the import when:

- a frame is off the grid or used twice;
- the layout has an autotile table;
- the last frame jumps from the first beyond core's `qa.loopSeam` bound.

Fix the declaration or the art; do not retry as is.

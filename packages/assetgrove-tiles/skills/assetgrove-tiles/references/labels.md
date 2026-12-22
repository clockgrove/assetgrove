# Label the cells

Read this to mark tiles as walkable, by kind, or drawn above characters, on an imported or a generated sheet.

## The labels

A cell can carry a kind, whether it is walkable, and whether it draws above or below characters, as `fields.cellLabels`:

```json
{ "cellLabels": { "grid": { "cellWidth": 16, "cellHeight": 16, "margin": 1, "spacing": 2 }, "cells": { "r0c0": { "kind": "ground", "walkable": true, "draw": "below" } } } }
```

- `kind` is one of the project's tile kinds: `tileKinds` in the nearest `.assetgrove/labels.json` at or above the `--profile` file's folder, else `ground`, `wall`, `object`, `water`. Keep the profile in the project. Another kind exits 2, as does an address outside the grid or on an animated tile's later frame (label its first frame).
- `assetgrove import ... --propose-labels` asks a model once (`tiles:labels`, role `vision`, paid) to label the drawn cells. It stages nothing and exits 0 with `fields.read.cellLabels`. Show the proposal; once the person confirms it, write it into the spec and import again. Never confirm it yourself.
- A generated `tiles:terrain` or `tiles:objects` candidate gets labels proposed at stage, written as `c<n>-tiles-terrain/labels.json` (`c<n>-tiles-objects/labels.json`). Show them and, once the person confirms them (correcting the file if needed), pick with `assetgrove pick --run <run> --candidate c<n> --target <dir> --labels <file>`. The person confirms that pick, even under headless settings or a `pick` delegation. `pick_batch` takes no labels. Picked without `--labels`, the sheet has none.
- `cellLabels.grid` is the grid the labels were confirmed on. A re-import keeps them while cell size, margin and spacing are unchanged; with another grid it exits 2: propose again.
- The Godot pack's `godot:tile-set` writes the labels into the TileSet.

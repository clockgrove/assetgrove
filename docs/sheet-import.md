# Sheet import and sheet generation

For a [finished PNG or WebP strip or grid](#a-finished-strip-or-grid), use `stage-source` to keep every pixel in place. For generated contact sheets, use `import`. A sheet drawn in one call keeps the character's identity across frames. The import path turns a sheet into game-ready strips, whether Assetgrove generated it, another tool did, or a person drew it. `fix-frame` repairs a single frame ([animation.md](animation.md#per-frame-fix)).

## The commands

```sh
# A sheet made elsewhere: slice, clean, and stage a grouping proposal.
pnpm assetgrove import --sheet bram-sprite-sheet.png --profile profile.json --bible .assetgrove/art-direction/BIBLE.md \
  --asset bram --tool "image generator" \
  --digital-source-type trainedAlgorithmicMedia --frames 57 \
  --hints idle,walk-right,walk-left,crouch-hop,look,sit-groom

# Or have the model draw the cycle as one sheet (spec: assetId, animationFamily, frames.count).
pnpm assetgrove generate-sheet --spec fern-walk.json --bible .assetgrove/art-direction/BIBLE.md --profile profile.json

# After reviewing and confirming grouping.json:
pnpm assetgrove write-families --import .assetgrove/imports/<import> --target ../my-game
```

Imports are staged under `--imports` (default `.assetgrove/imports`). The sheet prompt of `generate-sheet` states the family's motion template: its beats, a held pose where the template allows little change, and the loop. `--brief <brief.json>` adds the author's brief, checked as `plan` checks one.

For generated animation sheets, the prompt asks for at least 10% of each cell clear on every side. A whole figure may cross an internal grid line. If a figure touches the outside of the sheet, Assetgrove names the frame and side, keeps the sheet and its record, and offers no pick. A one-pixel gap passes this check. The rule does not apply to a sheet you supply.

## What each step does

1. **Slice.** On a sheet with any pixel below alpha 128, pixels at alpha 128 or more are foreground. Otherwise the background is the median colour of the sheet's border. Figures are connected components; a sharp drop in size separates them from labels and specks. Small components inside a figure's box stay as detached parts; others are dropped.

   A grid is detected from the figures' centres and only numbers them, so a tail reaching into the gutter stays whole. `--grid <columns>` sets the grid; `--components` skips it and numbers figures in reading order. A cut fails when one cell holds two whole figures, or when cell edges cut through most of the figures' area. A failing cut is refused, never sliced to fit.

   **A blob its area cannot tell is judged.** A component under the figure size but at least 4% of the largest gets one `sheet-blob` decision. So does a small one outside every figure's box. The answer is `figure` (one frame), `part` (joins the nearest figure), `label` or `speck` (dropped). Blobs close together are asked about once, so a label's letters cost one call. A clean sheet makes no call. At most 24 blobs are asked per sheet, the largest first; the rest are dropped and counted in `import.json`'s `slice.unjudged`. `slice.blobs` records each answer, so the step replays.

   **The frame count is checked.** `generate-sheet` requires exactly the spec's `frames.count` figures, and `import --frames <count>` that many. Another number is refused, naming the empty cells or outsize figures. `import` exits 2. `generate-sheet` exits 5 and keeps the sheet and `sheet.json` in the import directory, to import by hand with `--grid`.

2. **Remove the background**, to the target's [style profile](#style-profile). Pale markings inside the figure stay opaque (`markingPixels` counts them). The figure's outer edge gets soft 8-bit alpha with no background tint. See [Frame checks](#frame-checks) for halo limits and refusals. `frames/` keeps each cleaned frame (`fNNN.png`) and its crop before removal (`fNNN.source.png`) for the [`holes` check](animation.md#the-checks).

3. **Register.** Each frame's feet baseline and its family's pin point go to the anchor, by default the bottom centre of the target's frame. Within a family, scale is normalised to the median √(opaque area), clamped to ×0.8–1.25. A `planted` family (by its [motion template](animation.md#which-template), or with none) pins the centre of its bottom 10%; a `moving` one pins its centre of mass. The first write fits one scale for every family and stores it in `import.json` as `scale`; later writes reuse it. `crisp` edges resample nearest-neighbour, `antialiased` ones with premultiplied alpha.

4. **Measure jitter.** Jitter is the largest distance, in px, of a registered frame's baseline or pin point from the anchor. A family over the bound (`--jitter-bound`, default 1 px) is refused, and nothing is written.

5. **Propose a grouping.** A vision model sees the numbered contact sheet (`contact.png`) and the subject's references. It proposes families, frame order, mirror pairs, actions and facings, with a reason for each, in `grouping.json` with `"status": "proposed"`.

6. **The author confirms.** Edit `grouping.json` and set `"status": "confirmed"`; `write-families` refuses any other status. A family's fields:
   - `frames`: frame numbers in play order; a frame may repeat for a hold. Or `mirrorOf`: another family, flipped horizontally.
   - `action` and `facing` ([animation.md](animation.md#facing)). A mirror with no facing gets its source's, mirrored.
   - `template`: the motion template, or `"none"`. Unset, a family named like a template uses it, a `generate-sheet` sheet uses the one chosen for it, and any other is written `undecided`.
   - `frame` (`{"width": 16, "height": 12}`): the family's own frame. It is registered alone at scale 1; a figure that does not fit is refused.
   - `anchor`, with `frame`: the pixel the frames were already registered on. Frames stay as drawn, and jitter is not held to the bound.
   - `durationMs`: the family's frame time.
   - `fields`: target fields (semantic, footprint, accessibility label). A mirror takes its source's under its own.

7. **Write.** One strip, manifest and provenance file per family, in the target's layout, with the review field at the profile's pending value. Spec `fields` merge key by key, most specific winning: the import's (`import --spec` with a `sprite-strip` spec), the requesting spec's, then the family's own. Templates read them as `{{spec.fields.*}}`, and the write confirmation covers them. A `generate-sheet` spec's fields go to the family named its `animationFamily`. Without one, they go to the only family with frames of its own (`fieldsNote` says so), else `write-families` exits 2.

   The target's validator runs on each family. `preview.html` loops every written strip with its jitter. Each family gets animation QA, `preview/<family>.onion.png` and `preview/<family>.webp` ([animation.md](animation.md)).

```json
{
  "status": "confirmed",
  "families": [
    { "name": "idle", "frames": [1, 2, 3, 4, 5, 6], "reason": "standing, breathing" },
    {
      "name": "walk-right",
      "frames": [7, 8, 9, 10, 11, 12, 13, 14],
      "reason": "a right walk cycle",
      "template": "walk",
      "action": "walk",
      "facing": "east"
    },
    {
      "name": "walk-left",
      "mirrorOf": "walk-right",
      "reason": "the right walk, mirrored",
      "template": "walk",
      "action": "walk",
      "facing": "west"
    }
  ],
  "unassigned": []
}
```

The steps are [transform](transform.md) operations. Importing is `slice → matte`, the contact sheet is `register → apply-style`, and writing is `flip` (for mirrored families) `→ register → apply-style → join`. `import.json` and each strip's provenance list them under `steps`.

### Frame checks

On opaque sheets, halos and leftover background each have a 0.5% limit by default. Set `--max-halo <fraction>` (0 to 1) for a wider limit. On transparent sheets, outline colours never count as background.

Repeating an older import that reported success despite failed frames rechecks the result and keeps your edits to `grouping.json`.

If a frame fails a check, `import` exits 5 (`qa_found_nothing`) and lists failed checks by frame (`failed` in JSON). `write-families` refuses any grouping that uses a failed frame.

## Pixel rendering

Under `style.rendering: "pixel"`, a spec's `frames.artHeight` asks each frame's art height. After the matte, `fit-art` ([transform.md](transform.md#operations)) resamples finer art onto the asked grid, one factor per sheet. Each frame gains `pixel-grid` and `pixel-fit` checks; `pixel-fit` fails, naming both sizes, beyond a sixth off, and `write-families` refuses such frames. Coarser art is never enlarged.

## Style profile

The target profile's optional `style` decides post-processing.

| Field                   | Values                                          | Default                                                              |
| ----------------------- | ----------------------------------------------- | -------------------------------------------------------------------- |
| `style.alpha.mode`      | `soft` (8-bit alpha) or `binary` (0 or 255)     | `soft`; `binary` under `rendering: "pixel"`                          |
| `style.alpha.threshold` | the opacity bounds count from, and binary's cut | 1 for soft, 128 for binary                                           |
| `style.color.rule`      | `full` (no quantization) or `palette`           | `full`                                                               |
| `style.color.palette`   | `#rrggbb` colours for the palette rule          | the bible's palette                                                  |
| `style.edges`           | `antialiased` or `crisp` (nearest-neighbour)    | `crisp` for binary alpha or `rendering: "pixel"`, else `antialiased` |

A painterly world declares `{ "alpha": { "mode": "soft" }, "color": { "rule": "full" } }`. A pixel-art world declares `{ "alpha": { "mode": "binary" }, "color": { "rule": "palette" }, "edges": "crisp" }`. `stage`'s image kinds follow the same profile ([target-profile.md](target-profile.md)).

## Model calls and keys

- `sheet`: one, by `generate-sheet`.
- `vision`: one grouping proposal, unless `import --no-propose`. Its output is capped and forecast at the most it can cost ([models.md](models.md#default-routes)).
- `sheet-blob`: one per ambiguous blob. `generate-sheet` forecasts 24.
- `prompt-policy`: one with `--bible`, even with `--no-propose`.
- `identity`: one with a locked character, in shadow mode too; `--identity-mode off` skips it.

Every call is forecast by `--dry-run` and reserved against the run cap (`--cap`, at most and by default `caps.runUsd`). Default routes and prices are in [models.md](models.md). `import --no-propose` on a clean sheet, with no `--bible` and no lock, needs no key.

## Provenance

A family's provenance record (`generator: "sheet-import"`) holds:

- the source sheet: path, SHA-256, media type, and the model or tool that made it;
- the model calls Assetgrove made, with their prompts, request IDs, times and costs;
- the identity score against the character's lock in `--lock-bible`, or in `--bible` when that is a `BIBLE.md` ([generation-knobs.md](generation-knobs.md#identity-lock-scoring)). In enforce mode a sheet below the threshold is imported, but `write-families` refuses it;
- the style, frames, mirroring, reason, common scale and jitter;
- `steps`, each with parameters, engine, version and pixel hashes;
- per strip frame: its number, sheet hash, cell, tool and transforms.

Manifest templates can read `{{output.jitterPx}}` and `{{profile.style}}`. `{{output.palette}}` is set only under a palette rule; a full-colour template reads `{{output.palette?}}`.

Strips carry the [Digital Source Type disclosure](transform.md#digital-source-type-disclosure). An untagged external sheet stays `undeclared`, and every write into a target, hand-off or package refuses it. Declare it with `--digital-source-type`: `trainedAlgorithmicMedia` for a model's sheet, `compositeWithTrainedAlgorithmicMedia` for human work edited with a model. `--tool` alone does not establish origin.

## Scale and placement

`import` reports the changes it makes for the contact preview in `previewTransforms`. `write-families` reports each family's `transforms` for the written strip. Grouping can change the scale. Check the frame's scale and movement even when all checks pass. A scale of 1 can still mean the figure moved. With crisp edges, a fractional scale can change pixel patterns, so the result points to `stage-source` for finished art.

## A tile sheet

`import --spec <spec.json>` with a kind that imports, such as the tiles pack's `tiles:sheet`, takes a bought or hand-drawn sheet in by cell. The bytes stay as given. It stages candidate `c1` of the request's run for `pick`, and requires `--origin` ([Declared origins](#declared-origins)). For your own drawing, give a declaration such as `{"kind":"human-made","evidence":"I drew these tiles."}`. Only a `third-party` sheet needs the supplier, proof of purchase and licence terms. The tiles pack documents the spec, the checks and `--propose-labels` ([`tiles:sheet`](../packages/assetgrove-tiles/README.md#the-tilessheet-kind-a-bought-or-hand-drawn-sheet), [cell labels](../packages/assetgrove-tiles/README.md#cell-labels)). Its label kinds come from the nearest `.assetgrove/labels.json` at or above the profile's directory ([Project labels](library.md#project-labels)).

With a spec of kind `sprite-strip`, `import --spec` imports the file as a contact sheet, exactly as without `--spec`. `--origin` is optional and `--propose-labels` is refused. The spec's `fields` apply to every family `write-families` writes.

## A finished strip or grid

Run `stage-source --source fox.png --spec walk.json --profile profile.json --digital-source-type digitalCreation` for a strip you drew. Use a static PNG or WebP with no gaps or margins. The spec gives the size in pixels of one frame and the number of frames to stage.

```json
{
  "kind": "sprite-strip",
  "assetId": "fox",
  "animationFamily": "walk",
  "frames": { "width": 32, "height": 32, "count": 4, "cells": [4, 5, 6, 7] }
}
```

Cells start at 0 in the top left and run left to right, then top to bottom. On a 128×64 sheet this spec takes the second row. Stage the same file again with a separate spec for `idle` and `cells` set to `[0, 1, 2, 3]` for the first row. If the target names files by `assetId` alone, use distinct IDs such as `fox-walk` and `fox-idle` so one animation cannot overwrite the other. Each run gives one candidate to `pick`, a horizontal PNG strip with the decoded pixels copied exactly.

List `count` indices in playback order. You can repeat cells. Omit `cells` to take the whole grid in order, in which case it must hold exactly `count` frames. Both sheet dimensions must be whole multiples of the frame dimensions. The output can contain up to 65,536 frames and 67,108,864 pixels.

## An editable source (Aseprite)

`stage-source --source <file.aseprite> --spec <spec.json> --profile <profile.json> --digital-source-type <type>` renders an Aseprite file as a strip, staged as candidate `c1` of a run. It makes no model call and spends nothing.

- It reads the tag named the spec's `animationFamily`, or every frame when the file has no tags.
- It keeps the tag's playback direction. Each frame keeps its own duration even if the profile sets a default. Set `frames.durationMs` in the spec to give all frames the same duration.
- `pick` warns when a hand-off format loses timing or direction. Include `{{output.frames}}` in a manifest template to keep both.
- Only the normal blend mode is supported, for layers and visible groups; a group must be fully opaque.
- The canvas must be the spec's `frames` size, else the profile's frame size.
- Provenance records `editableSource`: path, sha256, tag, frames and durations. An edited file is a new run.
- An `.aseprite` file embeds no source type. Declare `--digital-source-type` and, for scripted art, `--origin` or staging exits 2.

`pick` records lineage to the source file, so a later edit is a new rendition of the same asset ([library.md](library.md)).

## A still you already have

With a single-frame kind such as `still`, `stage-source --source <file> --spec <spec.json> --profile <profile.json>` stages a PNG, JPEG, WebP, HEIC or HEIF, as displayed. It becomes candidate `c1` of a run. It makes no model call, needs no key and spends nothing.

- It must be the spec's `frames` size, else the profile's, with a visible pixel (exit 2 otherwise).
- The decoded pixels become a PNG. A JPEG is opaque. An animated PNG or WebP, a 16-bit PNG or a non-sRGB profile exits 2 before a crop or mask can hide it.
- The candidate has `frames`, `anchor` (the spec's, else the bottom centre) and `bounds`, and one reason, `source-pixels`.
- `--digital-source-type` declares what made it: `algorithmicMedia` for a script, `digitalCreation` for a person. An embedded type is kept. Without either, staging exits 2.
- `--origin <origin.json>` records who made it ([Declared origins](#declared-origins)). Staging requires it unless an AI source type or a `digitalCreation` declaration establishes origin. Provenance names the file, never its path.

`pick` the run, or several under one confirmation with `pick --batch`. The still then goes through hand-off, `atlas check` and the library like a generated one; the [credits report](library.md#credits-report) lists its origin. In a batch, entries sharing `atlas-pack` pages are packed together and the pages written once. Any other file two entries both write is refused before anything is written.

## What to export before staging

For a still, convert the colours to sRGB before exporting one frame as an 8-bit PNG. Removing the profile alone leaves the wrong colours.

| Tool or project                                     | Export for Assetgrove                                               |
| --------------------------------------------------- | ------------------------------------------------------------------- |
| Photoshop (PSD), Krita (KRA), GIMP (XCF), Procreate | A flattened PNG with transparency where needed                      |
| Illustrator, Inkscape (SVG)                         | A PNG rasterised at the target frame size                           |
| Aseprite                                            | A tagged Aseprite file for a strip, or one frame as PNG for a still |
| Spine                                               | A PNG sprite sheet for `import`, or a single pose as PNG            |
| LDtk                                                | The tileset PNG for `import`                                        |
| Blender, Maya, 3ds Max (FBX, OBJ, USD)              | A PNG render for a still, or a rendered sheet for `import`          |

## A sound you already have

`stage-source` with an audio kind (`sfx`, `ambience` or `music`) stages a WAV, Ogg (Vorbis or Opus) or M4A as candidate `c1` of a run. It makes no model call, needs no key and spends nothing. An Ogg or M4A needs FFmpeg ([audio.md](audio.md#decoding-a-sound-you-already-have)). The sound becomes the kind's master as a generated one does, recorded in `fields.audio`. The kind's exact checks then run; a failed check exits 2 naming it, and nothing is staged. The candidate's first reason is `source-audio`. `--digital-source-type`, `--origin` and `pick` work as for a still.

## The video route

`generate-sheet --technique video` makes the cycle from an image-to-video clip, which holds identity across motion better than a sheet. Use it for a walk or run whose sheets keep drifting or failing `footprint-drift`. For a held motion such as `idle` it tends to add motion. The sheet route is the default: one image call, no FFmpeg, and cheaper ([design decision](decisions/animation.md#animation-cycles-from-an-image-to-video-route)).

```sh
pnpm assetgrove generate-sheet --technique video --spec pip-walk.json --bible .assetgrove/art-direction/BIBLE.md --profile profile.json
# In-betweening: the clip ends on a given frame (the key pose again closes a loop).
pnpm assetgrove generate-sheet --technique video --spec pip-walk.json --bible BIBLE.md --profile profile.json --last-frame pip-key.png
```

1. **The clip.** One `video` call asks for 5 s from the spec's `keyPose`, else `--first-frame`, else the subject's first lock reference. `--last-frame` sets the end frame. Both endpoints share a 16:9 canvas, placement and scale. Transparency is flattened onto `#e8e8e8`. The figure gets at least 20% clear on each side, including above and below. Templates with `contact` other than `all` get at least 40% above. A frame that already fits stays in place. If one endpoint must shrink to fit inline, both shrink together. The job handle is journalled, so a resumed run collects the same clip.
2. **Frames.** The developer's FFmpeg (`audio.ffmpeg`, else `ffmpeg` on PATH) decodes the clip as the tool `video:ffmpeg`, approved before the clip is paid for ([settings.md](settings.md)). Muse also requires approval for a video-only stream copy in case the container needs it. Frames come out 512 px tall. Before loop selection, a figure touching any frame edge refuses the clip with the frame number and side. Exit 5 keeps the clip and `clip.json` under `--imports`. If a local error prevents the stream copy from running to completion, resume the queued job after correcting it. If FFmpeg exits unsuccessfully or returns no video, only `clip.json` is kept, with the response hash and charge. Registration fits the figure to the target frame and anchor, excluding the added room.
3. **The loop.** One loop is the shortest stretch of at least `frames.count` frames that leaves the first pose and returns. With `--last-frame`, it is the whole clip less that frame. `frames.count` frames are taken evenly over it. A template with `loop: false` takes them over the whole clip, both ends included.
4. **Import.** The frames are laid out as a grid sheet and imported as a generated sheet.

`--dry-run` and `estimate generate-sheet` list the `video` job in place of `sheet`; the cap, ledger and confirmation apply as for an image. `import.json` and every strip's provenance record the `video` call, `technique: "video"` and the clip (`video.mp4`, with its sha256). They also record the decode, the frames sent (`firstFrame`, `lastFrame`) and the loop (`cycle`), so the strip replays from its record. A paid clip FFmpeg cannot decode, or with too few frames, exits 5 `qa_found_nothing` with `spentUsd` and `kept`. The clip is kept under `--imports` with `clip.json`.

## Declared origins

`import --origin <origin.json>` records supplied evidence beside the sheet's IPTC source type:

```json
{
  "kind": "third-party",
  "evidence": "The original artist supplied this licence with the download.",
  "source": "https://example.test/art/fern",
  "license": "CC-BY-4.0",
  "attribution": "Fern sprites by Example Artist",
  "terms": {
    "commercial": "yes",
    "modification": "yes",
    "redistribution": "not-stated",
    "reference": "no",
    "wording": "You may use and edit these sprites in commercial games. Credit the artist."
  }
}
```

| Field         | Meaning                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------ |
| `kind`        | `third-party` or `human-made`.                                                                   |
| `evidence`    | Required. The supplier's licence note, or the person's declaration for `human-made`.             |
| `source`      | Required for `third-party`.                                                                      |
| `license`     | The licence name. Recorded as evidence; Assetgrove does not read it to decide anything.          |
| `attribution` | Optional credit line, listed by the [credits report](library.md#credits-report). Never inferred. |
| `terms`       | Third-party only: [Supplier terms](#supplier-terms).                                             |

Evidence and licence text are kept verbatim in the import, the family's provenance and the library card. The file's bytes enter the request digest. A third-party record does not assert human authorship: declare the source type with `--digital-source-type`. An embedded AI source type wins over a conflicting human-made declaration; the card then classifies the media as `ai-generated`, and provenance keeps both.

### Supplier terms

`terms` records what the supplier's licence allows, as a person read it. Its fields are `commercial`, `modification`, `redistribution` (of the files) and `reference` (use as a generation reference). Each is `"yes"`, `"no"` or `"not-stated"`. `wording` keeps the supplier's text verbatim. A third-party origin without `terms` states nothing.

The confirmation of `write-families`, `pick` and `library adopt` shows the terms, and its digest covers them, so changed terms need a new confirmation. `op` and `recipe` carry a third-party origin from a source's `<source>.provenance.json` into their record, and `fix-frame` from that record into the fix. Sources from two different third parties are refused.

| Action                                    | Needs `yes` for                                                           | Refusal                         |
| ----------------------------------------- | ------------------------------------------------------------------------- | ------------------------------- |
| `write-families`, `pick`, `library adopt` | `commercial`, `modification`; `reference` when a model made media from it | exit 7 `license_refused`        |
| release `deliver`                         | `commercial`, `modification`, `redistribution`                            | `origin_terms`, nothing written |

Every hand-off into a game is commercial use of a modified copy. Reference use is a media-making call (such as `fix-frame` on an imported strip) on third-party media; vision and decision calls are not. A refused permission's `outcome`, in `error.terms` and in the `origin-terms` evidence's `problems`:

| `outcome`     | When                                                                                                |
| ------------- | --------------------------------------------------------------------------------------------------- |
| `forbidden`   | The answer is `no`.                                                                                 |
| `unstated-no` | `redistribution` or `reference` is not stated, which counts as no.                                  |
| `question`    | `commercial` or `modification` is not stated: read the wording, record `yes` or `no`, import again. |

A card whose origin does not parse fails `origin-terms`. Provider output grants still apply to every call.

## Make a set of pieces

Leave space between pieces. A shape may cross a grid line. The cell containing most of the shape keeps it, including detached details. Pieces touching one another or the sheet edge go to repair. Look under `unrecognised` for the cell, sides and saved sheet.

A subject marked as a character in the bible gets the style’s figure proportions in every state. To mark one here, use `{ "name": "gardener", "kind": "character", "states": ["idle"] }` in `subjects`. Other pieces get no figure proportions.

Give `pieces.json` distinct subjects and states. Use lowercase letters, digits and single hyphens, up to 48 characters per name and 256 pieces total.

```json
{
  "scale": "set",
  "references": [{ "role": "style", "path": "paint/garden.png" }],
  "subjects": [
    {
      "name": "bean",
      "height": 40,
      "shows": "Show the plant alone without a pot.",
      "references": [{ "role": "piece", "path": "approved/bean.png" }],
      "states": ["young", { "name": "grown", "shows": "Show two pods and no flowers." }]
    },
    { "name": "soil", "states": ["dry", "wet"] }
  ]
}
```

Use `shows` for what to paint or leave out. Quote any words to paint, as in `"shows": "a sign reading “Farm Shop”"`. A state adds to its subject's description. Paths start beside the pieces file. Use `piece` for an approved likeness, `style` for how the world is painted and `layout` for what stands where. The set's pictures go on every sheet. A subject's pictures go only with that subject.

With `"scale": "set"`, the forecast includes one vision call to compare the pieces after repairs. Give any subject a positive `height` for its tallest state. Use one unit throughout, such as centimetres. Vision estimates the rest in that unit, or chooses a shared unit if none are supplied. Shorter states keep their painted proportions.

The manifest’s `drawHeight` gives the height of that state in set units. Each PNG gets its own dimensions. The manifest's `anchor` is the bottom-centre pixel measured from the top left (`pieceFoot` if the template uses `anchor` for something else). Omit `scale` to keep every PNG in the profile frame.

Set the profile's `frames.width` and `frames.height`, use a still layout keyed by `spec.assetId` and include the `atlas-pack` preset.

```sh
pnpm assetgrove generate-pieces --spec pieces.json --bible BIBLE.md --profile profile.json --target ../game --dry-run
```

Check each sheet’s prompt, references and the repair allowance before removing `--dry-run`. The command keeps as many subjects together as possible within the minimum sheet count. Later sheets use the first for style and scale. When a subject spans sheets, the painter also gets a numbered drawing of an earlier state if one was found. The preview assumes the requested states were found. Review the named PNGs and the recognition report for each pass. Vision can misidentify art. Exit 5 means gaps remain after repair. A complete result gives a file for `pnpm assetgrove pick --batch <file>` to confirm all pieces together.

Vision compares states on the sheet and against earlier drawings, including during repair. It flags changes in shape, viewpoint or fittings and amounts in the wrong order. Spell out what matters in `shows`, such as “half full, no tap”.

Missing and differing pieces share one repair pass. If vision sees a different object, the painter starts from a clean drawing of the same subject and changes it to the requested state. For a local fault or when no clean state exists, the painter edits the original drawing, using a clean state for comparison when available. The forecast includes the reference pictures. Each sheet starts with one draw and one reading.

The longest measured thinking took 9,416 tokens. A reading allows 16,384 for thinking plus 128 per cell. If the answer stops early, `unchecked` lists the `sheet` and `cell` of each piece drawn but not checked. Run the same command again to reread the saved sheet without repainting it, allowing 24,576 tokens plus 128 per cell. Earlier checks survive where the new answer stops short. Missing blank padding needs no retry. The forecast uses the larger limit from the start.

Among usable copies, including duplicates, the first with the fewest differences wins. If a repair call fails after all pieces were found, you keep the set including completed corrections. The report marks `repairFailed` and gives the reason in `repairError`. Repeat the same command to retry the failed step using the saved sheets and valid readings. The closing summary names remaining differences by asset ID. In `--json`, read the top-level `differences` map. Open `display.review` to see them beside the drawings. A set with all pieces present is complete and ready for human review even if differences remain.

In a program, import `lookupPiece` from `@clockgrove/assetgrove/extension`. Given the parsed atlas index, `lookupPiece(index, "soil", "wet")` returns the page image and frame for `soil--wet`, or undefined. For set scale it also returns `drawHeight`. Choose one pixels-per-unit value for the scene. Draw the atlas rectangle at height `drawHeight * pixelsPerUnit` and width `height * frame.w / frame.h`, with its bottom centre on the ground. The PNG keeps its registered resolution.

Before release, generate at least 20 pieces on the default image route and have a person inspect the states, style, transparency and alignment.

### Redraw a set in a new look

Reuse the original inventory, target and profile. Supply a new style bible and optionally a finished picture for its colours.

```sh
pnpm assetgrove generate-pieces --restyle --spec pieces.json --bible new/BIBLE.md --profile profile.json --target ../game --palette painting.png --dry-run
```

Remove `--dry-run` to draw. Each sheet uses the matching current picks for identity. Missing or changed picks stop the request. Keep `"scale": "set"` for picks at their own sizes. Check the recognition report for gaps and visible words, then inspect the registered frames at play size. Vision can miss text. The old set stays in place until you confirm `pick --batch` with the new batch file.

### Review at play size

For set scale, open `display.review` to see all recovered pieces on one ground line, even without a display profile. Scroll sideways to compare sizes and hover over a piece for its name and height.

For visibility checks, set [pieceDisplay](target-profile.md#piece-display) before running `generate-pieces`. Open the returned `display.review` file at 100% zoom before picking. Each ground shows the registered frames at their smallest size. Piece names link to the staged run records. Incomplete sets show only recovered pieces. With no recovered pieces there is no review.

For each entry in `display.grounds`, inspect `pairs` of similar asset IDs and `faint` IDs that blend into that ground. Check the [pixel comparison](decisions/scene-pieces.md#piece-visibility) against the intended meaning yourself. Two different drawings can both read as a moon.

### Labelled pair results

Run `pnpm test --test-name-pattern=labelledPairs test/release/piece-display.test.ts`. Eight synthetic pairs compare a white 4×8 bar on black in an 8×8 frame with a variant. Labels follow the intended token identity.

- False passes **1/4 (25%)**. A one-pixel shift escaped detection. The copy, slight shade change and chipped corner were flagged.
- False alarms **1/4 (25%)**. A distinct token with a grey 2×2 badge was flagged. The grey, narrow and 2×2 corner-cut tokens passed.

This small diagnostic set illustrates failure modes. It does not measure human recognition on game art or textured ground.

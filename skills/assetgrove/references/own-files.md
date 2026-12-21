# Files the person already has

Read this when the person drew, bought or made a file and wants it in the game: a sprite sheet, an Aseprite file, a picture, a sound or a 3D model. Most of it is free. Options as `--help` prints them; the "MCP tool" line gives the tool and its arguments.

## Which command

| They have | Use |
| --- | --- |
| A sheet of animation frames, from any tool | `import`, then `write-families` ([animation.md](animation.md)) |
| A tile sheet | `import --spec` with the tiles pack's `tiles:sheet`; load the `assetgrove-tiles` skill |
| An Aseprite file | `stage-source` with a `sprite-strip` spec |
| A finished picture | `stage-source` with a `still` spec |
| A sound (WAV, Ogg, M4A) | `stage-source` with an `sfx`, `ambience` or `music` spec ([sound.md](sound.md)) |
| A `.glb` to turn into 2D sprites | `render-sprite`, with a `camera` in the profile |
| A `.glb` character to re-rig or simplify | `rig`, `lod` ([models-3d.md](models-3d.md)) |
| A file that may already be in the library | `intake`: free, exact matches only |
| A hand edit of an asset already picked | `library adopt` ([pick-and-review.md](pick-and-review.md)) |

## Ask where it came from

Ask before importing, because `pick` refuses a file whose source it doesn't know:

- **How it was made.** Pass `--digital-source-type`: `digitalCreation` for a person's work, `algorithmicMedia` for a script's, `trainedAlgorithmicMedia` for an AI model's.
- **Who made it, if not them.** Write an `--origin` file: `{"kind": "third-party", "source": "<supplier>", "evidence": "<proof of purchase or licence note>", "license": "<name>", "terms": {"commercial": "yes", "modification": "yes", "redistribution": "not-stated", "reference": "no", "wording": "<the supplier's words>"}}`.

The person reads the licence and gives each `terms` answer. Never fill one in from a guess: Assetgrove refuses with exit 7 a use the terms don't allow, and it can only be as right as the record. See [supplier terms](https://github.com/clockgrove/assetgrove/blob/main/docs/sheet-import.md#supplier-terms).

## Stage it and pick it

`stage-source` makes one candidate, `c1`, in a run. Show its `previews`, then `pick`. A picture must match the frame size of the spec or profile exactly; it is never resized. A sound is trimmed and levelled like a generated one, and must pass the same checks.

## A sprite sheet

1. `import --sheet <file> --profile <profile.json> --asset <id> --tool "<what made it>"`, with `--hints idle,walk-right` for the animations they name and `--frames <count>` if they know it. Grouping is a paid model call; `--no-propose` skips it. Forecast it first with `--dry-run`.
2. If it doesn't cut cleanly, try `--grid <columns>`, then `--components` for figures not on a grid.
3. Continue from step 4 of [a new cycle](animation.md#a-new-cycle).

## Commands

### `import`

```text
import --sheet <sheet.png> --profile <profile.json> --asset <id> --tool <name> [--origin <origin.json>] [--spec <spec.json>] [--bible <BIBLE.md>] [--subject <name>] [--hints idle,walk-right,...] [--frames <count>] [--grid <columns>] [--components] [--max-halo <fraction>] [--no-propose] [--propose-labels] [--cap <usd>] [--work-item <label>] [--imports .assetgrove/imports] [--digital-source-type <IPTC code or URI>] [--provider-script <module>] [--lock-bible <BIBLE.md>] [--identity-mode <off|shadow|enforce>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Slices a contact sheet from any tool into frames under `--imports` and removes the background to the profile's style. A vision model proposes animation families in `<import>/grouping.json`, status `proposed`. A person confirms or edits them for `write-families`.

- `--no-propose` skips the grouping call.
- `--frames` refuses a sheet not slicing into exactly that many figures (exit 2).
- `--max-halo` sets the matte limit (default 0.005 of edge pixels).
- With `--lock-bible`, a locked subject's sheet is scored against its identity lock, unless `--identity-mode off`.
- With `--bible`, the bible's text makes the first call the prompt-policy check.
- `--origin` records a human-made or third-party origin. A person writes a third-party supplier's `terms`; hand-offs exit 7 unless they allow the use. See [supplier terms](https://github.com/clockgrove/assetgrove/blob/main/docs/sheet-import.md#supplier-terms).

**With `--spec`.** A `sprite-strip` spec still imports a contact sheet; its `fields` reach every family written. A kind that imports (the tiles pack's `tiles:sheet`) takes the file as given with a third-party `--origin`, staging candidate `c1` for `pick`. What the spec omits returns in `fields.read` (exit 2) to confirm; `--propose-labels` has a model propose it (paid). Such a spec refuses the contact-sheet options.

See [sheet import](https://github.com/clockgrove/assetgrove/blob/main/docs/sheet-import.md).

MCP tool: `import`, arguments `sheet`, `spec`, `profile`, `asset`, `tool`, `origin`, `digitalSourceType`, `bible`, `subject`, `hints`, `frames`, `grid`, `components`, `maxHalo`, `noPropose`, `proposeLabels`, `lockBible`, `identityMode`, `cap`, `imports`, `workItem`, `runs`, `round`.

### `stage-source`

```text
stage-source --source <file> --spec <spec.json> --profile <profile.json> [--runs .assetgrove/runs] [--digital-source-type <IPTC code or URI>] [--origin <origin.json>] [--json]
```

Stages a file the developer has as candidate `c1`: no model call, key or spend. The spec's kind decides what the file is:

- A strip kind (`sprite-strip`): an Aseprite file. Stages the frames of the tag named `animationFamily` (every frame when untagged), layers composited.
- A single-frame kind (`still`): a PNG, JPEG, WebP or HEIC. Stages the pixels as drawn, or the [region](commands.md#image-regions)'s, as a PNG.
- An audio kind (`sfx`, `ambience`, `music`): a WAV, Ogg or M4A. Stages the kind's WAV master, which must pass its checks (exit 2). Ogg and M4A need FFmpeg (`audio.ffmpeg`, else `ffmpeg` on PATH).

An image's canvas must match the spec's `frames` size, else the profile's (exit 2). Declare `--digital-source-type` (`algorithmicMedia` or `digitalCreation`), or `pick` refuses it. `--origin` records an origin as `import` takes it.

MCP tool: `stage_source`, arguments `source`, `spec`, `profile`, `runs`, `digitalSourceType`, `origin`.

### `render-sprite`

```text
render-sprite --model <model.glb> --spec <spec.json> --profile <profile.json> [--runs .assetgrove/runs] [--digital-source-type <IPTC code or URI>] [--json]
```

Renders a `.glb` at the profile's `camera` as candidate `c1`: a `still` spec gives the rest pose, a `sprite-strip` spec the clip named its `animationFamily`. The profile's style applies; `fields.groundPoint` records the ground point. A camera-less profile, missing clip or oversized model exits 2; scale never changes. Source type: `--digital-source-type`, else the `.glb`'s, else undeclared. Spends nothing. See [rendered sprites](https://github.com/clockgrove/assetgrove/blob/main/docs/rendered-sprites.md).

MCP tool: `render_sprite`, arguments `model`, `spec`, `profile`, `runs`, `digitalSourceType`.

### `intake`

```text
intake <file> --target <target directory> [--profile <profile>] [--json]
```

Lists exact byte matches in the target's library, old versions included, under `matches`. `outcome` is `distinct`, or `decision-required` with the outcomes `existing-version`, `keep-separate` and `exit` that pick chooses for a staged candidate. Different bytes are distinct. An unfetched Git LFS pointer exits 2. Read-only, free.

MCP tool: `intake`, arguments `file`, `target`, `profile`.

# Files the person already has

Read this when the person drew, bought or made a file and wants it in the game: a sprite sheet, an Aseprite file, a picture, a sound or a 3D model. Most of it is free. Options as `--help` prints them; the "MCP tool" line gives the tool and its arguments.

## Contents

- [The first message](#the-first-message)
- [Which command](#which-command)
- [Record where it came from](#record-where-it-came-from)
- [Stage it and pick it](#stage-it-and-pick-it)
- [A sprite sheet](#a-sprite-sheet)
- [Commands](#commands): [`import`](#import), [`stage-source`](#stage-source), [`render-sprite`](#render-sprite), [`intake`](#intake)

## The first message

Find out what you can first: read any licence or note beside the file, check the file itself, see which engine the game uses, and whether its repository is public (`gh repo view --json visibility`). State only what you measured: `ffprobe <file>` gives a sound's length and format, and an image tool a picture's size. After `stage-source`, a sound's length is `fields.audio.durationS` of its candidate in `runs show`. If you can't measure something, leave it out.

Then ask for everything only they know in one message, two or three short numbered questions, each with an answer they can just accept:

1. **Source and terms, said back in plain words, for a yes.** Quote only what the note says. Add what that means here: a file that may not be shared on its own must stay out of a public repository, so you'd keep it out of Git. The cost is that a teammate's copy of the game won't have it until they get the file too. If you couldn't tell, ask whether the repository is public.
2. **For a sound, how loud,** as a recommendation: "I'd set your sounds to the usual reference level, so later ones match it. OK?" That is -23 LUFS, -1 dBTP ([sound.md](sound.md#before-the-first-sound)); don't make them give a number.
3. **Setup,** if the project has no `.assetgrove` folder: a separate branch, nothing changes until they approve.

Close with what they'll get: nothing is generated and it costs nothing, where the file will land, and what makes it work in their engine ([what "in the game" means](pick-and-review.md#what-in-the-game-means)).

### An example

For a bought door sound: "Found your door creak and its note: from the Old House pack by Example Audio, fine in commercial games, edits allowed, not to be passed on as a file. Bringing it in is free, and nothing is generated. 1) Is that right, and is your game's repository public? Either way I'd keep the sound file out of it. 2) I'd set it to the usual reference loudness, so later sounds match. OK? 3) OK to add Assetgrove on a separate branch? Then it's a normal sound file in your Unity project, and I can hook it up to the door if you like."

## Which command

`stage-source` takes a finished file as it is. Use `import` for contact sheets that need cleanup and alignment or for tile sheets.

| They have | Use |
| --- | --- |
| A finished PNG or WebP strip or grid | `stage-source` with a `sprite-strip` spec to keep every pixel in place |
| A generated contact sheet | `import`, then `write-families` ([animation.md](animation.md)) |
| A tile sheet | `import --spec` with the tiles pack's `tiles:sheet`; load the `assetgrove-tiles` skill |
| An Aseprite file | `stage-source` with a `sprite-strip` spec |
| A finished picture | `stage-source` with a `still` spec, not `import` |
| A sound (WAV, Ogg, M4A) | `stage-source` with an `sfx`, `ambience` or `music` spec, not `import` ([sound.md](sound.md)) |
| A `.glb` to keep as a 3D model | `stage-source` with a `character-3d` or `prop-3d` spec |
| A `.glb` to turn into 2D sprites | `render-sprite`, with a `camera` in the profile |
| A `.glb` character to re-rig or simplify | `rig`, `lod` ([models-3d.md](models-3d.md)) |
| A file that may already be in the library | `intake`: free, exact matches only |
| A hand edit of an asset already picked | `library adopt` ([pick-and-review.md](pick-and-review.md)) |

## Record where it came from

Record what they confirmed, because `stage-source` refuses unknown origins and source types:

- **How it was made.** Pass `--digital-source-type`: `digitalCreation` for a person's work, `algorithmicMedia` for a script's, `trainedAlgorithmicMedia` for an AI model's.
- **Who made it, if not them.** Write an `--origin` file: `{"kind": "third-party", "source": "<supplier>", "evidence": "<proof of purchase or licence note>", "license": "<name>", "terms": {"commercial": "yes", "modification": "yes", "redistribution": "not-stated", "reference": "no", "wording": "<the supplier's words>"}}`.

Fill `terms` from the licence's own words and have the person confirm them. Never guess one: record `not-stated` where the licence is silent.

- `commercial` and `modification` must be `yes`, or the pick exits 7.
- `redistribution` is sharing the file itself. "Don't share the files on their own" is `no`. The game can still ship with it, but the file stays `private`, out of Git, without being asked. A release `deliver` refuses it.
- `reference` is using it to steer AI models. See [supplier terms](https://github.com/clockgrove/assetgrove/blob/main/docs/sheet-import.md#supplier-terms).

## Stage it and pick it

`stage-source` makes one candidate, `c1`, in a run. Show its `previews`, then `pick`. A picture must match the frame size of the spec or profile exactly; it is never resized. A sound is trimmed and levelled like a generated one, and must pass the same checks.

For several finished files, call `stage_source` once with `entries`, or save the same JSON array and run `stage-source --batch files.json --profile profile.json --target game --json`. Mix kinds freely. Get each kind and asset ID from the person or their specs. Never guess from folder names.

```json
[
  {"source":"fox.png","spec":{"kind":"still","assetId":"fox"},"digitalSourceType":"digitalCreation"},
  {"source":"bell.wav","spec":"bell.json","digitalSourceType":"algorithmicMedia","origin":{"kind":"human-made","evidence":"I scripted the bell."}}
]
```

Give shared `profile`, `target`, `digitalSourceType` and `origin` once on the command or tool. An entry can override them. Each needs a profile and target. An entry's spec and optional origin can be objects or paths. Resolve paths from the working directory.

Fix every error by its one-based index and retry. Invalid entries prevent all staging. Intact runs are reused. Show each run's previews. Pass the returned `entries` to `pick_batch`, or save just that array and run `pick --batch picks.json` for one confirmation.

## A sprite sheet

For finished frames, use `stage-source` with a spec like `{"kind":"sprite-strip","assetId":"fox","animationFamily":"walk","frames":{"width":32,"height":32,"count":4}}`. Cells run from 0 left to right, then top to bottom. To take just the second row of a four-column grid, add `"cells":[4,5,6,7]` inside `frames`. Give each animation its own spec. If the target names files by `assetId` alone, use distinct IDs such as `fox-walk` and `fox-idle` so one animation cannot overwrite the other.

For a generated contact sheet, show the person any scale and movement the preview reports. With crisp edges and fractional scaling, offer `stage-source` if the art is already finished.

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

**With `--spec`.** A `sprite-strip` spec still imports a contact sheet; its `fields` reach every family written. A kind that imports (the tiles pack's `tiles:sheet`) takes the file as given with a required `--origin` (give `human-made` and their authorship evidence for their own tiles, ask for supplier, purchase evidence and terms only for `third-party`), staging candidate `c1` for `pick`. What the spec omits returns in `fields.read` (exit 2) to confirm; `--propose-labels` has a model propose it (paid). Such a spec refuses the contact-sheet options.

See [sheet import](https://github.com/clockgrove/assetgrove/blob/main/docs/sheet-import.md).

MCP tool: `import`, arguments `sheet`, `spec`, `profile`, `asset`, `tool`, `origin`, `digitalSourceType`, `bible`, `subject`, `hints`, `frames`, `grid`, `components`, `maxHalo`, `noPropose`, `proposeLabels`, `lockBible`, `identityMode`, `cap`, `imports`, `workItem`, `runs`, `round`.

### `stage-source`

```text
stage-source --source <file> --spec <spec.json> --profile <profile.json> [--runs .assetgrove/runs] [--digital-source-type <IPTC code or URI>] [--origin <origin.json>] [--json]
stage-source --batch <file.json> [--profile <profile.json>] [--target <dir>] [--runs .assetgrove/runs] [--digital-source-type <IPTC code or URI>] [--origin <origin.json>] [--json]
```

Stages a file the developer has as candidate `c1`: no model call, key or spend. The spec's kind decides what the file is:

- A strip kind (`sprite-strip`) takes a finished PNG or WebP [grid](#a-sprite-sheet) or an Aseprite file. For Aseprite it stages the frames of the tag named `animationFamily` (every frame when untagged), layers composited.
- A single-frame kind (`still`): a PNG, JPEG, WebP or HEIC. Stages the pixels as drawn, or the [region](commands.md#image-regions)'s, as a PNG.
- A 3D kind (`character-3d`, `prop-3d`): a self-contained `.glb`. Stages the original bytes. Show the turntable `previews` and measurements in `fields`. A prop can have animated nodes. Leave clips out of its spec.
- An audio kind (`sfx`, `ambience`, `music`): a WAV, Ogg or M4A. Stages the kind's WAV master, which must pass its checks (exit 2). Ogg and M4A need FFmpeg (`audio.ffmpeg`, else `ffmpeg` on PATH).

A still or Aseprite canvas must match the spec's `frames` size, else the profile's (exit 2). Unless the file embeds a type, declare `--digital-source-type` or staging exits 2. Supply `--origin` as for `import` unless an AI source type or a `digitalCreation` declaration establishes origin.

MCP tool: `stage_source`, arguments `source`, `spec`, `profile`, `runs`, `digitalSourceType`, `origin`, `entries`, `target`.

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

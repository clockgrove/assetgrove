# Animation cycles and sprite strips

Read this for a walk cycle or any other sprite animation, for missing directions, or for one bad frame. For an existing file, read [own-files.md](own-files.md) first. For finished PNG or WebP strips and grids, use `stage-source` then `pick`. For generated contact sheets that need registration, use `import` then return here for `write-families`. Options as `--help` prints them; the "MCP tool" line gives the tool and its arguments.

## Contents

- [A new cycle](#a-new-cycle)
- [When sheets drift](#when-sheets-drift)
- [Fill in missing directions](#fill-in-missing-directions)
- [Commands](#commands): [`puppet`](#puppet), [`puppet-edit`](#puppet-edit), [`generate-sheet`](#generate-sheet), [`write-families`](#write-families), [`animation-qa`](#animation-qa), [`fix-frame`](#fix-frame), [`fill-facings`](#fill-facings)

## A new cycle

1. **Check the references.** The bible needs a picture of the subject and a `perspective` sample ([images.md](images.md#which-command)). Without them, make and pick a still first, add it with `bible anchor add --role positive --subject fox`, and set a picture that shows the game's camera angle with `bible perspective` ([style-bible.md](style-bible.md)). If one is missing, say which and offer the next step: a picture they send, or one you make first.
2. **Write the spec:** `{"kind": "sprite-strip", "assetId": "fox", "animationFamily": "walk", "frames": {"count": 8}}`. Add `"gait": "quadruped"` for a four-legged walk. A family named `idle`, `walk`, `sniff`, `eat`, `play` or `shelter` gets that motion's checks; for another name, set `template` to one of them or to `"none"`, or a model decides.
3. **Forecast** `generate-sheet` and tell the person the cost, then run it. The forecast covers this sheet only: if the subject's picture or the `perspective` picture is still to be made, say so, with the price of that too. One call draws the whole cycle, which keeps the character the same across frames.
4. **Show them the import's `contact.png`** with its numbered frames, and the families proposed in `grouping.json`.
5. **They confirm the grouping:** a person corrects it if needed and sets its `status` to `confirmed`. That is theirs because it decides which frames ship, in what order.
6. **`write-families --import <dir> --target <game>`**, which they confirm. Show them each family's loop, `preview/<family>.webp` in the import.
7. **`animation-qa --import <dir> --profile <profile.json>`** (forecast it first) for the checks a model makes. A failure names the frame: repair it with `fix-frame`.

`stage` of a `sprite-strip` is the other way: it edits an approved `keyPose` picture once per frame. Prefer a sheet.

## When sheets drift

Use `generate-sheet --technique video` when a character changes between frames or the motion needs many in-betweens. It animates the key pose with an image-to-video model and needs the person's approved FFmpeg (`audio.ffmpeg`, else `ffmpeg` on PATH). It costs more per strip and tends to add motion to a held pose, so forecast both. See [the video route](https://github.com/clockgrove/assetgrove/blob/main/docs/sheet-import.md#the-video-route).

With a rigged `.glb` of the character and a `camera` in the profile, `render-sprite` ([own-files.md](own-files.md)) draws strips free.

## Fill in missing directions

`library check` reports `facing_missing` when the profile's `animation.facings` asks for directions a character lacks.

1. Forecast `fill-facings` and show the person its `steps`. A missing direction is mirrored from its opposite (free) or generated (paid). With a rigged `.glb` as the spec's `model` and a profile `camera`, it is rendered from the model (free).
2. A mirror swaps left and right. For a character with a one-sided feature, such as an eye patch or a sword hand, list the direction in the spec's `generateFacings`. A mirror that would flip a feature the identity lock records fails with exit 5; add the direction there and rerun.
3. After their yes, run it: one import per direction. Show each direction's `handedness` reasons; a generated direction's are advice. They confirm each `grouping.json`, then `write-families`.
4. Check the set together: `animation-qa --action <action> --subject <subject> --target <dir> --profile <profile.json>`, with `--bible` for identity.

See [animation](https://github.com/clockgrove/assetgrove/blob/main/docs/animation.md#filling-a-direction-set).

## Commands

### `puppet`

Choose a painted puppet for a biped seen from the side whose walk, mouth and grip need independent control. Use `--quadruped` for a side-view animal with a tail that walks or runs. Choose a sprite strip for a turn toward the viewer or individually painted poses. Use a 3D model for a moving camera and views from any angle.

```text
puppet --subject <id> --bible <BIBLE.md> --profile <profile.json> [--held <object> | --quadruped] [--cap <usd>] [--runs <dir>] [--round <n>] [--work-item <label>] [--provider-script <module>] [--dry-run] [--json]
```

Start with a picked [turnaround](images.md#turnaround) with a side view. Forecast before staging. Show the person the review picture and open or share the local walk.html animation. Call out pin disagreements and every fault. Pick this run individually into a fresh folder only after they choose.

MCP tool: `puppet`, arguments `subject`, `bible`, `profile`, `held`, `quadruped`, `cap`, `runs`, `round`, `workItem`.

### `puppet-edit`

```text
puppet-edit --run <dir> (--joint <name> --x <px> --y <px> | --limb <name> --length <px>) [--json]
```

Free. Set neck, shoulder, farShoulder or hip in body pixels, head in head pixels, or change arm, forearm, thigh or shin length. Show the refreshed review before pick.

MCP tool: `puppet_edit`, arguments `run`, `joint`, `x`, `y`, `limb`, `length`.

### `generate-sheet`

```text
generate-sheet --spec <spec.json> --bible <BIBLE.md> --profile <profile.json> [--technique <sheet|video>] [--first-frame <image>] [--last-frame <image>] [--cap <usd>] [--imports .assetgrove/imports] [--lock-bible <BIBLE.md>] [--identity-mode <off|shadow|enforce>] [--brief <brief.json>] [--note <text>] [--max-halo <fraction>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Has the model draw a whole animation cycle as one sheet, then imports it as `import` does. A sheet not slicing into `frames.count` figures exits 5 and is kept.

- `--brief` adds the author's brief. `--lock-bible`, `--identity-mode` and `--max-halo` work as for `import`.
- `--technique video` animates from the spec's `keyPose` (else `--first-frame`, else the identity lock) to `--last-frame`; the approved FFmpeg (`audio.ffmpeg`, else `ffmpeg` on PATH) decodes one loop of `frames.count` frames. An undecodable or short clip exits 5. See [the video route](https://github.com/clockgrove/assetgrove/blob/main/docs/sheet-import.md#the-video-route).

MCP tool: `generate_sheet`, arguments `spec`, `bible`, `profile`, `technique`, `firstFrame`, `lastFrame`, `brief`, `note`, `maxHalo`, `cap`, `imports`, `lockBible`, `identityMode`, `workItem`, `runs`, `round`.

### `write-families`

```text
write-families --import <import directory> --target <target directory> [--grouping <import>/grouping.json] [--jitter-bound 1] [--json]
```

Writes one strip and manifest per family of a `confirmed` grouping into the target, review pending, registered within the jitter bound in pixels. The status grants nothing: a person confirms these families' write and the grouping's digest.

- Show the person any scale or movement reported for the written frames. The import preview may use a different scale.
- Runs the target's validator (exit 6) and pick's licence checks (exit 7).
- After a failed write of shared `atlas-pack` pages, `unwrittenInAtlas` names the families to write again.
- A family with no motion template is written undecided; `animation-qa --import` decides it.

Spends nothing; only a person confirms it.

MCP tool: `write_families`, arguments `import`, `target`, `grouping`, `jitterBound`.

### `animation-qa`

```text
animation-qa (--strip <strip.png> --family <name> --profile <profile.json> | --import <import directory> | --action <action> --subject <name> --target <dir> --profile <profile.json> [--bible <bible.md>]) [--out .assetgrove/animation] [--subject <name>] [--spec <spec.json>] [--anchor x,y] [--no-vision] [--cap <usd>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Checks a strip against its motion template, and for loop and continuity on pixels. Vision calls judge identity flicker and holes; `--no-vision` skips them, free. Writes a QA report, onion-skin sheet and looping preview per family into `--out`.

- `--strip` checks one strip.
- `--import` checks every family `write-families` wrote from that import.
- `--action` checks every direction of the action in the library, then the directions against each other, and writes `<subject>-<action>.directions.json`.

Exits 5 when a check fails, naming its frame or the directions.

MCP tool: `animation_qa`, arguments `strip`, `family`, `profile`, `import`, `target`, `action`, `bible`, `out`, `subject`, `spec`, `anchor`, `noVision`, `cap`, `workItem`, `runs`, `round`.

### `fix-frame`

```text
fix-frame --strip <strip.png> --family <name> --profile <profile.json> --frame <n> (--from <n> | --key-pose <image>) --out <directory> [--subject <name>] [--spec <spec.json>] [--note <text>] [--provenance <strip>.provenance.json] [--bible <BIBLE.md>] [--anchor x,y] [--cap 2] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Regenerates one frame (1-based) with a reference-guided edit from an approved neighbour or the key pose. When the figure's scale is ambiguous, a `fix-scale` decision picks it. Only that frame changes. Writes the strip, provenance and QA into `--out`. Another strip's provenance file exits 2.

MCP tool: `fix_frame`, arguments `strip`, `family`, `profile`, `frame`, `from`, `keyPose`, `out`, `subject`, `spec`, `note`, `provenance`, `bible`, `anchor`, `cap`, `workItem`, `runs`, `round`.

### `fill-facings`

```text
fill-facings --target <game dir> --spec <spec.json> --bible <BIBLE.md> --profile <profile.json> [--cap <usd>] [--imports .assetgrove/imports] [--lock-bible <BIBLE.md>] [--identity-mode <off|shadow|enforce>] [--max-halo <fraction>] [--work-item <label>] [--provider-script <module>] [--digital-source-type <IPTC code or URI>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Fills the facings a character lacks for one action, as the profile's `animation.facings` requires. The spec names the character (`subject`, else `assetId`), the `action` and `frames`. Each missing facing is one step:

- `mirror` (free): the opposite facing exists or is generated in this request.
- `generate` (one sheet): nothing can be mirrored, or the facing is in the spec's `generateFacings` (else the profile's `animation.facings.generate`).
- `render` (free): a generated facing, when the spec names a rigged `.glb` as `model`. Needs the profile's `camera`.

A mirror source with no declared source type refuses the request. A failed direction is listed with its spend; the others run; exit 5. Writes one import per direction, none into the target. See [animation](https://github.com/clockgrove/assetgrove/blob/main/docs/animation.md#filling-a-direction-set).

MCP tool: `fill_facings`, arguments `target`, `spec`, `bible`, `profile`, `cap`, `imports`, `lockBible`, `identityMode`, `maxHalo`, `workItem`, `digitalSourceType`, `runs`, `round`.

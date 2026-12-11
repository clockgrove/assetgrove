# Inputs: asset spec, style bible and target profile

Assetgrove reads three files the game owns: the asset spec and the target profile (JSON), and the style bible (Markdown with YAML front matter). Relative paths in a file resolve against that file's directory.

## Asset spec

```json
{
  "kind": "sprite-strip",
  "assetId": "fern",
  "animationFamily": "shelter",
  "frames": { "count": 6 },
  "anchor": { "x": 16, "y": 30 },
  "keyPose": "poses/fern-shelter-key.png",
  "fields": { "semantic": { "role": "actor", "entity": "grove.fern" } }
}
```

- `kind` selects the generator: `sprite-strip` (frame edits of an approved key pose), `still`, `prop-3d` ([props-3d.md](props-3d.md)), `character-3d` ([characters-3d.md](characters-3d.md)), or `sfx`, `ambience` and `music` ([Audio specs](#audio-specs)). Packs add kinds.
- `subject` names the bible subject. Default: `assetId`.
- `look` names one of the bible's `looks`, whose notes and references the asset gets too. An unknown look is refused before any spend.
- `frames.width` and `frames.height` default to the profile's frame size; `frames.count` to 1.
- `anchor` is the pivot in frame coordinates, where the subject's bottom centre sits. Default: the frame's bottom centre.
- `keyPose` (required for `sprite-strip`) is the approved image every frame is edited from. To make one, stage a `still` of the pose and name the chosen file.
- `composition` (`still`): a layout image and its `landmarks` ([decisions.md](decisions.md#a-still-keeps-a-callers-layout-and-landmarks-916)).
- `fields` holds extra values the manifest template reads as `{{spec.fields.*}}`.
- `tierClass` (3D) names the class whose limits apply when `model3d` nests tiers or budgets by class. A class-nested tier on a `character-3d` spec needs `tierClass` ([characters-3d.md](characters-3d.md#detail-levels-and-tiers)).

A kind that declares a `specSchema` ([extensions.md](extensions.md#spec-and-profile-schemas)) has each spec checked against it before any spend; an invalid spec exits 2 naming the field.

## Format lines

The shared files carry a `format` line as their first field: `assetgrove-target-profile/2`, `assetgrove-style-bible/1` (in `BIBLE.md`'s front matter), `assetgrove-style-preset/1` and `assetgrove-recipe/1`. A missing, newer, older or unknown line exits 2 `format_unsupported` with `error.reason` `missing`, `too_new`, `too_old` or `unknown`. A target profile at `/1` is read as `/2`. Specs, briefs and other request inputs carry no format line.

`assetgrove migrate <file> --kind <kind>` adds the line to a file without one and moves a target profile from `/1` to `/2`. `--kind` is `target-profile`, `style-bible`, `style-preset`, `recipe` or `settings`.

## Style bible

`init` writes the style bible to `.assetgrove/art-direction/BIBLE.md`; every command that takes `--bible` reads it. `plan` and `apply` compile its constitution ([generation-knobs.md](generation-knobs.md#four-layers)). Part of its front matter:

```yaml
anchors:
  positive:
    - { path: refs/fern-sheet.png, role: character sheet, subject: fern, view: sheet }
    - { path: refs/fern-front.png, role: turnaround, subject: fern, view: front, look: character }
    - { path: refs/yard.png, role: world mockup and perspective sample }
  negative: []
perspective: refs/yard.png
perspectiveDescription: isometric, three-quarter view from above
subjects:
  fern: { description: a grey adult four-legged character with a dark mask }
  den:
    description: a wooden den
    kind: structure
    bounds: { widthM: 1.6, heightM: 0.9, depthM: 1.2 }
```

[bible-format.md](../skills/art-direction/references/bible-format.md) describes every field. The model gets image references: the subject's references (the positive anchors naming it, then its identity lock's images), the perspective sample and a palette swatch. A subject with no references is refused. The prompt is composed from these fields and the spec, never typed freehand.

## Target profile

```json
{
  "format": "assetgrove-target-profile/2",
  "name": "my-game",
  "license": "MIT",
  "acceptedLicenses": ["CC-BY-4.0"],
  "style": { "alpha": { "mode": "soft" }, "color": { "rule": "full" } },
  "values": { "creator": "My Studio" },
  "frames": { "width": 64, "height": 64, "maxEdge": 256, "durationMs": 250 },
  "layout": {
    "media": "assets/source/{{spec.assetId}}/{{spec.animationFamily}}.{{output.extension}}",
    "manifest": "assets/manifests/{{spec.assetId}}/{{spec.animationFamily}}.json"
  },
  "manifest": {
    "assetManifestVersion": 1,
    "assetId": "{{spec.assetId}}",
    "animationFamily": "{{spec.animationFamily}}",
    "source": {
      "kind": "generated",
      "path": "{{output.path}}",
      "creator": "{{profile.creator}}",
      "tool": "assetgrove"
    },
    "license": "{{profile.license}}",
    "provenance": {
      "prompt": "{{provenance.prompt}}",
      "references": "{{provenance.referenceHashes}}"
    },
    "review": { "status": "pending" },
    "semantic": "{{spec.fields.semantic?}}",
    "frames": "{{output.frames}}",
    "anchor": "{{output.anchor}}",
    "bounds": "{{output.bounds}}",
    "palette": "{{output.palette?}}",
    "contentHash": "{{output.sha256}}"
  },
  "review": { "path": "review.status", "pending": "pending" },
  "validator": {
    "command": ["pnpm", "--filter", "@my-game/assets", "run", "validate", "{{manifest}}"]
  }
}
```

An unknown top-level field exits 2, listing the known fields. A field of the wrong type exits 2, naming its path. A profile may not carry `providers` or `extensionSettings`; those live in the [developer settings](settings.md).

Other fields: `identity` ([generation-knobs.md](generation-knobs.md#identity-lock-scoring)), `textures` ([handoff.md](handoff.md#ktx2-textures)), `camera`, the fixed camera `render-sprite` draws at ([rendered-sprites.md](rendered-sprites.md)), `model3d` ([characters-3d.md](characters-3d.md#detail-levels-and-tiers)), `animation` ([animation.md](animation.md)), and the sections below.

- **Style.** `alpha` (`mode` `soft` or `binary`, `threshold`), `color` (`rule` `full` or `palette`, optional `palette`), `edges` (`antialiased` or `crisp`) and `rendering` (`painterly`, `naturalistic`, `flat-cartoon`, `pixel` or `stylised-3d`). Defaults: soft alpha, full colour, antialiased edges; binary alpha gets crisp edges. A palette rule without a palette uses the bible's. Sheet import follows the style ([sheet-import.md](sheet-import.md#style-profile)). When `style` sets `alpha`, `color`, `edges` or `rendering`, `stage` mattes, resamples and runs `apply-style` on each `still` and `sprite-strip` candidate before QA. Without them, `stage` uses binary alpha snapped to the bible's palette.
- **Pixel rendering.** `rendering: "pixel"` defaults to binary alpha and crisp edges. `stage` and `apply` run each frame through `regrid` ([transform.md](transform.md#operations)) and place art one art pixel per frame pixel, never enlarged. A spec's `frames.artHeight` asks the art height in art pixels; `fit-art` resamples finer art onto it. `pixel-grid` fails, naming the frame, when a grid was not recovered or refused, or larger art pixels remain. `pixel-fit` fails, naming both sizes, when the art overflows the frame or misses the asked height by over a sixth ([decisions.md](decisions.md#pixel-art-comes-out-at-the-asked-art-height-913)). See [sheets](sheet-import.md#pixel-rendering).
- **Kind blocks.** `kinds.<kind>` may carry `values`, a [layout override](#kind-specific-layout), and the fields the kind declares in its `profileSchema` ([extensions.md](extensions.md#spec-and-profile-schemas)). It is checked at plan, before any spend; an undeclared field exits 2 naming `kinds.<kind>.<field>`. Model, tier and price stay on the route in the [developer settings](settings.md#roles-and-routes).
- **Templates.** `"{{a.b}}"` as a whole string inserts a value of any JSON type. `"{{a.b?}}"` drops the key when the value is undefined. `{{a.b}}` inside a longer string interpolates text. An undefined required value exits 2. A required `spec.*` value missing from the layout, or from the manifest when the `manifest` preset applies, is refused before any paid call, naming both.
- **Template values.** `spec.*` (with `fields` merged in), `profile.*` (`values`, `name`, `license`), `bible.version`, `output.*` (`path`, `mediaType`, `extension`, `sha256`, and for images `frames`, `anchor`, `bounds`, `palette`), `provenance` and `run.*` (`runId`, `candidateId`, `pickedAt`). A strip's `bounds` is described in [handoff.md](handoff.md#a-strips-bounds).
- **Licences.** `license` is the target's own licence, used for outputs whose provider grant allows relabelling. `acceptedLicenses` (default none) lists other licences the target takes, such as `CC-BY-4.0` when it publishes the credit line `{{provenance.outputGrant.attribution}}`. Hand-off refuses with exit 7 `license_refused`, before writing, an output whose grant is non-commercial, or neither allows relabelling nor is listed. An output from several non-relabelling calls carries each licence of the most restrictive, joined with `AND` in sorted order, and needs each listed. `{{profile.license}}` and `{{provenance.license}}` give the licence the output is declared under.
- **Provenance.** Each pick writes its provenance record at `layout.provenance`, inside the manifest when the template embeds `"{{provenance}}"`, or else beside the media as `<media path>.provenance.json`. Paths in the record are relative to the record's own file, with `/`. A file outside the target is named by file name and `sha256`. A provenance or manifest folder named from `{{output.sha256}}` is refused before writing: the mark is embedded before the hash is known. Use the hash in a file name. Each call records `costSource` (`provider` or `estimate`) and `requestIdSource` (`provider`, or `local` when Assetgrove made the ID).
- **Project root.** Reference paths in the bible and the images a request names (`keyPose`, an identity-eval case's `image`, `fix-frame --key-pose`) must resolve, symlinks followed, inside the project root. The root is the nearest ancestor of the naming file's directory holding `.git` or `.assetgrove`, else that directory; the home directory never counts. A path outside it exits 2 before any provider call.
- **Validator.** `validator.command` is an argv array, run without a shell in the target directory after the pick is written, with `{{manifest}}` and `{{media}}` replaced. A non-zero exit is a rejection (exit 6 `validator_rejected`). It runs only with an approval tied to its hash ([decisions.md](decisions.md#command-approvals-are-hashed-relative-to-the-git-top-level-shims-are-refused)). Without one it exits 8 `confirmation_required` before writing. A person may accept it in an MCP form or at a TTY, or approve it with `assetgrove confirm <hex>`.
- **Review.** Assetgrove sets the field at `review.path` to `review.pending` and never writes another value there.
- **Media.** Each output declares its media type and extension; the target's `.gitattributes` decides what Git LFS stores.

### Kind-specific layout

`kinds.<kind>.layout` overrides `media` and, optionally, `manifest` for that kind; an omitted `manifest` uses `layout.manifest`. `layout.provenance` and the manifest template stay global. For example, icons through `still` without an animation family:

```json
{
  "library": { "root": "assets" },
  "kinds": {
    "still": {
      "layout": {
        "media": "assets/icons/{{spec.assetId}}.{{output.extension}}",
        "manifest": "assets/manifests/icons/{{spec.assetId}}.json"
      }
    }
  }
}
```

Make a manifest field optional when icons lack it: `"animationFamily": "{{spec.animationFamily?}}"`.

Each override must stay under the library root: the explicit `library.root`, else the prefix of the top-level `layout.media`. Loading refuses an escaping path, naming the kind and field. A profile with an override and neither root is refused.

## Audio

The optional `audio` block sets what audio masters are made to and checked against.

| Field                | Meaning                                                                                                                                       | Default                                   |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `sampleRate`         | Hz, an integer of at least 1000.                                                                                                              | 44100 (Godot's mix rate)                  |
| `bitDepth`           | `"8"`, `"16"`, `"24"`, `"32"`, `"32f"` or `"64"`.                                                                                             | `"16"`                                    |
| `channels`           | `{ sfx, ambience, music }`, each `mono` or `stereo`.                                                                                          | `sfx` mono; `ambience` and `music` stereo |
| `loudness`           | `target` (LUFS), `tolerance` (LU), `truePeakCeiling` (dBTP), `encoderHeadroom` (dB); optional `music`, `ambience`, `sfx` blocks.              | none                                      |
| `durationToleranceS` | Seconds a track or cue may sit from its brief's duration.                                                                                     | 0.5                                       |
| `silenceLimitMs`     | The most leading or trailing silence an `sfx` may keep.                                                                                       | 50                                        |
| `setSpreadLu`        | LU a variant set's member may sit from the set's median loudness.                                                                             | 2                                         |
| `delivery`           | `formats` (`wav`, `vorbis`, `opus`, `aac`) and `masterInSourceOnly`: what the target ships of a picked sound ([audio.md](audio.md#contract)). | `{ "formats": ["wav"] }`                  |

`loudness` has no default. An audio request on a profile without it exits 2 at plan, before any spend. A headless setup may set `audio.loudness` in the [developer settings](settings.md); the profile's block wins. `init` offers the [EBU R 128](https://tech.ebu.ch/publications/r128) reference (-23 LUFS, -1 dBTP) but never writes it. A `music`, `ambience` or `sfx` block overrides `target`, `tolerance` and `truePeakCeiling` for that kind; `encoderHeadroom` is block-wide.

```json
{
  "audio": {
    "loudness": {
      "target": -23,
      "tolerance": 1,
      "truePeakCeiling": -1,
      "encoderHeadroom": 1,
      "music": { "target": -16, "truePeakCeiling": -1 }
    }
  }
}
```

### Audio specs

- `sfx`: `brief`, `maxDurationS` (above 0, at most 30). Trimmed, faded and gained by its maximum momentary loudness. A variant set member adds `subject` and `variant` (1 to 99), and its `assetId` must be `<subject>-NN` (`footstep-03`).
- `ambience`: `brief`, `loopS`. Looped to exactly `floor(loopS x sampleRate)` frames.
- `music`: `brief`, `form` (`track` or `cue`), `durationS` (required without `loop`), `loop` (`{ bpm, bars, beatsPerBar }`, tracks only). `instrumentation`, `sections`, `theme`, `bpm`, `meter` and `key` go in the prompt and are never measured.

A master's measured length is checked against `maxDurationS`, `loopS` or `loop`. A step that refuses, such as a gain past the true-peak ceiling, is recorded in `fields.audio.refused` and fails `audio:loudness`. An `sfx` under 400 ms skips `gain` and is judged on true peak alone. `audit <folder> --checks loudness` judges each variant set with `audio:set-loudness`: every member within `setSpreadLu` of the median.

## Library

The optional `library` block places the asset library ([library.md](library.md)):

- `root`: a path inside the target. Default: the directory part of `layout.media` before the first `{{`, else the target root.
- `game`: the first segment of `asset://` addresses. Default: a slug of `name`.
- `log`: `false` turns `log.md` off.

## Hand-off presets

```json
"handoff": [{ "preset": "manifest" }]
```

That is the default. Every hand-off (`pick`, `write-families`) runs these steps:

1. Each entry's `options` is checked against its preset's schema. An unknown preset, an invalid option, an empty list, an empty `kinds`, or a kind no entry applies to exits 2 and writes nothing. The entries that apply to the asset's kind run, in list order.
2. The media, its sidecars, its provenance and each preset's files are written. Every path is checked first.
3. Each preset reads back what it wrote. A failure exits 6 `handoff_check_failed`, with `error.problems` as `{ preset, problem }`; the validator does not run and the pick is not recorded.
4. The approved validator runs.

Core's presets are `manifest` (the template at `layout.manifest`), `atlas-json`, `aseprite-json`, [`atlas-pack`](handoff.md#packed-atlas-pages), [`unity`](handoff.md#unity) and [`tiled`](handoff.md#tiled) ([handoff.md](handoff.md)). A file written over the manifest fails the `manifest` check. Packs add presets ([extensions.md](extensions.md#engine-presets)).

### One profile for a whole game

An entry with `kinds` applies to exactly those kinds. An entry without `kinds` applies to every kind its preset supports:

- `manifest`: every kind;
- `atlas-json`, `aseprite-json`: strip kinds;
- `atlas-pack`: image kinds, tile sheets included;
- `unity`: image and model kinds;
- `tiled`: image kinds, writing only for tile sheets;
- a pack's preset: the kinds its pack says.

This profile for a Godot game packs strips and stills onto atlas pages but leaves the tile sheets whole:

```json
"handoff": [
  { "preset": "manifest" },
  { "preset": "atlas-pack", "kinds": ["sprite-strip", "still"] },
  { "preset": "godot:sprite-frames", "options": { "project": "game" } },
  { "preset": "godot:tile-set", "options": { "project": "game" } },
  { "preset": "godot:gltf", "options": { "project": "game" } },
  { "preset": "godot:audio", "options": { "project": "game", "format": "ogg" } }
]
```

| The asset's kind                                | Runs                                            |
| ----------------------------------------------- | ----------------------------------------------- |
| `sprite-strip`                                  | `manifest`, `atlas-pack`, `godot:sprite-frames` |
| `still`                                         | `manifest`, `atlas-pack`                        |
| `tiles:terrain`, `tiles:sheet`, `tiles:objects` | `manifest`, `godot:tile-set`                    |
| `prop-3d`, `character-3d`                       | `manifest`, `godot:gltf`                        |
| `sfx`, `ambience`, `music`                      | `manifest`, `godot:audio`                       |

A preset supports kinds by name and trait. `godot:tile-set` supports the tiles pack's kinds and `godot:gltf` kinds that declare `media: "model"`. Another kind runs through them only from an entry whose `kinds` names it. When only every-kind presets such as `manifest` ran, the result's `handoffWarnings` names each entry left out, and `pick` prints it.

The result's `handoff` lists the presets that ran. `atlas check` compares an `atlas-pack` entry that names `kinds` only with picked sprites of those kinds. `assetgrove doctor` and the replacement preview ask every preset of the profile.

## Spend

`spend.dailyLimitUsd` and `spend.workItemLimitUsd` lower the developer settings' `caps.dailyUsd` and `caps.workItemUsd` ([settings.md](settings.md#caps-and-ledger)); they never raise them. A paid call or run that would cross a cap exits 3 `cap_refused` before any provider call; `error.limit` holds `name` (`daily`, `work-item` or `project`), `workItem`, `target`, `limitUsd`, `spentUsd`, `requestedUsd` and `ledger`. When more than one limit would be crossed, the refusal names the one with the least left. `--dry-run` reports what is left under each cap in `spend.limits` and `withinLimits`. Free calls, such as a provider script's, are never recorded or refused by these caps; the run's own `--cap` still applies.

`spend.projectLimitUsd` caps the project's total: everything the ledger records for this profile's target, over all time. The target is the real path of the profile file. Every paid call made under the profile records it as `target` in `<stateDir>/spend.jsonl`, so only this project's calls count. The limit is one more cap beside the others. It raises none of the developer settings' caps and does not change the run's `capUsd`. A call or run that would pass it exits 3 `cap_refused` with `error.limit.name` `project`. While the profile sets the limit, every `cap_refused` also carries `error.project`: `{target, projectLimitUsd, spentUsd, remainingUsd, forecastUsd}`, where `forecastUsd` is what the refused request needed. `assetgrove spend status --profile <profile.json>` shows the project's total against its limit, and its `--json` carries the same `project` object, with `forecastUsd` 0 (`null` when the profile sets no limit). Calls made before the target was recorded, or with no profile file, count toward no project.

## Relightable materials

`style.materials` sets the material channels, renditions, compression and lit previews the `assetgrove materials` command makes ([materials.md](materials.md)). No other command derives materials.

## Release policy

The optional `release` block sets what a release delivery (`assetgrove deliver --profile` without `--preview` or `--draft`) requires besides selecting no placeholder ([transform.md](transform.md#the-release-gate)):

```json
{
  "release": {
    "requireApproval": true,
    "timeZone": "UTC",
    "licenseWindows": [
      { "license": "LicenseRef-Vendor-EULA", "from": "2026-01-01", "until": "2026-12-31" }
    ]
  }
}
```

- `requireApproval` refuses a selected version whose status is not `approved`.
- Each `licenseWindows` entry names one SPDX licence id (or `id WITH exception`) and an optional inclusive `from` and `until` (`YYYY-MM-DD`).
- `timeZone`, an IANA zone, is required with `licenseWindows`. The delivery date is the calendar date in that zone, so use the licence's zone.

Bad fields, dates, zones or licence ids are refused when the profile is read.

## Project rules

The optional `rules` array declares data-only checks. Each rule has a unique `id`, a `kind`, and `severity` (`error` by default, or `warning`).

```json
{
  "rules": [
    {
      "id": "role",
      "kind": "required",
      "source": "spec",
      "field": "fields.role",
      "values": ["actor", "prop"]
    },
    { "id": "title", "kind": "required", "source": "card", "field": "title" },
    {
      "id": "labels",
      "kind": "labels",
      "required": ["actor"],
      "allowed": ["actor", "prop"],
      "severity": "warning"
    },
    { "id": "bytes", "kind": "media", "metric": "bytes", "max": 1048576 }
  ]
}
```

| Kind       | Checks                                                                                                           |
| ---------- | ---------------------------------------------------------------------------------------------------------------- |
| `required` | A dot path in the `spec` or the `card` is present, not null and not empty; with `values`, it equals one of them. |
| `labels`   | The card's `tags` include every `required` label and, with `allowed`, nothing else.                              |
| `media`    | `bytes`, `width` or `height` is at most `max`. Bytes count the final marked and signed file.                     |

Each finding's status is `passed`, `failed` or `unavailable`; unavailable evidence never passes.

- `plan` checks the spec, refuses an error before paid calls and reports the rest in `ruleFindings`.
- Hand-off checks the spec, the resulting card and the media; an error blocks the pick.
- Library checks and card edits check the card and the media; an error fails the check or blocks the edit.

A `warning` reports without blocking.

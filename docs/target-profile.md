# Inputs: asset spec, style bible and target profile

Assetgrove reads three files: the asset spec and the target profile (JSON) and the style bible (Markdown with YAML front matter). All three are data owned by the game; none of them is code here. Briefs, run options and recipes are further shared inputs. Relative paths in a file resolve against that file's directory.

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

- `kind` selects the generator: `sprite-strip` (frame edits of an approved key pose), `still` (one image), `prop-3d` (a static `.glb` prop; see [props-3d.md](props-3d.md)), `character-3d` (a rigged, animated `.glb`; its fields `gait`, `clips` and `heightM` and the profile's `model3d` section are in [characters-3d.md](characters-3d.md), including `model3d.handoff`, the clip fields and side images a target's validator takes), or the audio kinds `sfx`, `ambience` and `music` ([audio.md](audio.md)). A new kind is a new generator.
- `tierClass` (optional, 3D models) names the class whose limits apply in a profile whose `model3d.tiers` or `model3d.budgets` are nested by class, for example `character` or `prop`. For the budgets it defaults to `prop` for `prop-3d` and `character` for `character-3d`, and a nested `model3d.budgets` without the class is refused (exit 2 `invalid_input`) ([characters-3d.md](characters-3d.md#detail-levels-and-tiers)).
- `subject` names the bible subject; it defaults to `assetId`.
- `look` (optional) names one of the bible's `looks`, such as `character` or `environment`. The asset gets that look's notes and references on top of the shared ones. An unknown look is refused before any spend.
- `frames.width` and `frames.height` default to the profile's frame size; `frames.count` defaults to 1.
- `anchor` is the pivot in frame coordinates: the bottom centre of the subject is aligned to it. It defaults to the bottom centre of the frame.
- `keyPose` (required for `sprite-strip`) is the author-approved key pose image; every frame becomes a reference-guided edit of it. A strip spec without one is refused before any spend. To make one through Assetgrove, stage a `still` spec of the pose (set `frames.width` and `frames.height` larger than the profile's frame size for a detailed reference), look at the staged candidates, and name the chosen file as `keyPose`.
- `fields` holds extra values the profile's manifest template reads as `{{spec.fields.*}}`.
- A kind that declares a `specSchema` ([extensions.md](extensions.md#spec-and-profile-schemas)) has every spec of that kind checked against it before any spend; an invalid spec is invalid input (exit 2) naming the field. Core's own kinds declare permissive schemas.

## Format lines

The shared files carry a `format` line as their first field, `assetgrove-<kind>/<n>`: `assetgrove-target-profile/2`, `assetgrove-style-bible/1` (the front matter of `BIBLE.md`), `assetgrove-style-preset/1` and `assetgrove-recipe/1`. A file with no line is refused with exit 2 (`format_unsupported`, `error.reason` `missing`) and the message names the line to add. A newer version is `too_new`, and a line that is unknown or belongs to another kind is `unknown`. A target profile at /1 is migrated in memory; any other earlier version is refused as `too_old`. Specs, briefs, groupings and other request inputs carry no format line.

`assetgrove migrate <file> --kind <kind>` adds the line to an unversioned file, as its first field (Markdown front matter is edited in place and the prose kept), and moves a target profile from `/1` to `/2`; `--kind` is `target-profile`, `style-bible`, `style-preset`, `recipe` or `settings` (a developer settings file). A file already current is reported as `current` and not written. Loaders still refuse an unversioned file until it is migrated.

## Style bible

`BIBLE.md` is the one style bible. `init` writes it to `.assetgrove/art-direction/BIBLE.md`, and every command that takes `--bible` reads it: `plan` and `apply` compile its constitution (axes, tone, tokens, anchors and identity locks; [generation-knobs.md](generation-knobs.md#four-layers)), and `stage`, `generate-sheet`, `import`, `look-dev`, `request-change` and `fix-frame` read the parts below from the same file. A part of its front matter:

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

- **A subject's references** are the positive anchors that name it as `subject` (one with a `look` only for specs of that look), then its identity lock's approved turnaround and `references`, each once. The perspective sample is not sent as a reference unless its anchor names a subject, and negative anchors are `plan`'s alone. A request for a subject with no references is refused, naming the subject.
- **`perspective`** (optional) is the image whose camera angle stills, strips and sheets match. A 2D request without it is refused, naming the field; 3D does not use it. **`perspectiveDescription`** (optional) tells vision QA what view the sample shows; without it QA compares against the sample alone.
- **`subjects`** (optional) describes each subject in plain words for the prompt and QA. A subject with an identity lock and no description is described by its lock's proportions and signature features. Each may also say what it is, `kind`: `character` (the default), `prop` or `structure`; a prop's or a structure's `turnaround` leaves out the notes the bible scopes to characters (the `proportions` axis). And it may declare its size, `bounds` (`widthM`, `heightM`, `depthM`, metres, each above 0), which shapes its turnaround's cells ([turnaround.md](turnaround.md)). An identity lock may carry the same `kind` and `bounds`; `subjects` wins where both set one.
- **The palette** is `tokens.palette`. Post-processing snaps every colour to it, and QA compares the candidate with the references.
- **The style notes** in each prompt come from the constitution: every axis, the audience and each content limit. An axis that a look overrides is written "unless the asset's look sets it", and a spec with that `look` also gets the look's value. The mood is `tone.moodRange`.
- **The identity locks** are in the same file, so `generate-sheet` and `import` read `--bible` for `--lock-bible` unless `--lock-bible` names another.

The bible may also list `styleReferences`: approved art of the game, sent as style references with new-image calls ([style-references.md](style-references.md)).

The subject's references, the perspective sample and a swatch of the palette are sent to the model as image references; the prompt is composed from these fields and the spec, never typed freehand.

`BIBLE.md` is the only style bible format: a JSON file given as `--bible` is refused (exit 2 `invalid_input`), naming `BIBLE.md`.

A bible that lists references requires `referenceLicense`, the terms they were provided under: an SPDX identifier, a `LicenseRef-*` or `NOASSERTION`. It is checked as non-empty text and not parsed. It covers the anchors, the identity-lock turnarounds and references, and the perspective sample; each anchor may set its own `license`.

An anchor may set `view`, which says what it shows of its subject: `front`, `left`, `right`, `back`, `three-quarter`, `sheet` (several views on one sheet) or `detail` (not a full-body view). `left` and `right` are the character's own sides, not the viewer's. A value outside this list is refused when the bible loads (exit 2). `role` stays free text and is never read for the view. A 3D character request ([characters-3d.md](characters-3d.md#what-a-candidate-is)) uses `view`; when it is not set, a model judges the view, and the answer is cached by the image's hash. A request whose references show no `front` view is refused before the first expensive call; a `sheet` does not count as a front view.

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

An optional `identity` object configures identity lock scoring: `mode` (`shadow`, the default, scores without filtering; `enforce` filters candidates below the threshold, except 3D characters, which it scores in shadow mode; `off`), `threshold` (0 to 1; when unset, the threshold recorded for the bible and decision model by `identity-eval --record`; `enforce` refuses a bible with no record or whose recorded eval did not meet the enforce bar, and shadow mode falls back to 0.5 for `cast` and 0.68 for `score` and `boolean`; see [decisions.md](decisions.md)) and `question` (`score`, `boolean`, or `cast`, which judges a candidate as a choice among every identity record in its bible and whether it is on-model for its subject). See [generation-knobs.md](generation-knobs.md#identity-lock-scoring).

The paths are illustrative.

`validator.command` is an argv array run in the target directory without a shell after `pick` or `write-families` writes. It is code a shared file names, so it runs only with an approval tied to its exact hash; see [decisions.md](decisions.md#command-approvals-are-hashed-relative-to-the-git-top-level-shims-are-refused). An unapproved validator exits 8 `confirmation_required` before anything is written, unless a person accepts it in an MCP client's form or at a TTY; `assetgrove confirm <hex>` approves a pending one. The provenance's `commands` records its hash and approval method.

- **Validation.** The profile's top-level fields are validated: `format`, `name`, `rules`, `release`, `license`, `acceptedLicenses`, `style`, `values`, `frames`, `camera`, `layout`, `manifest`, `review`, `validator`, `identity`, `spend`, `model3d`, `animation`, `audio`, `library`, `handoff`, `textures` and `kinds`. An unknown top-level field or a value of the wrong type is invalid input (exit 2).
- **Textures.** `textures` (optional) asks for KTX2 beside or instead of PNG for 2D outputs: `formats` (`png`, `ktx2`; default `["png"]`) and `ktx2` (`mode`, `mipmaps`, `colorSpace`, `maxRmse`). It is checked when the profile loads; see [handoff.md](handoff.md#ktx2-textures).
- **Kind blocks.** `kinds` (optional) holds one block per asset kind, keyed by the kind's id: `{ "kinds": { "pixel:sprite": { "values": { … }, "grid": 16 } } }`. A block may always carry `values`, a plain object that no core code reads yet, and the core-owned `layout` override described below. These two fields are excluded from the kind's `profileSchema` validation. Its other fields are the ones the kind declares in its `profileSchema` ([extensions.md](extensions.md#spec-and-profile-schemas)), and a kind that declares none accepts only `values` and `layout`. The block is checked when a request of that kind is planned, before any spend. A field the schema refuses, or an undeclared one, is invalid input (exit 2) naming `kinds.<kind>.<field>`. No kind can declare an endpoint, model, provider option, graph or command there: model, tier and price stay on the route in the [developer settings](settings.md#roles-and-routes).
- **Camera.** `camera` (optional) is the fixed camera `render-sprite` draws a 3D model at: `projection` (`parallel`), `yawDeg`, `elevationDeg` (0 to 90), `pixelsPerUnit` and an optional `light`. It is checked by its own schema (an invalid camera exits 2) and profiles without it are unchanged. See [rendered-sprites.md](rendered-sprites.md).
- **Style.** `style` is the world's style profile: alpha mode (`soft` or `binary`, with a `threshold`), colour rule (`full` or `palette`), edges (`antialiased` or `crisp`) and rendering (`painterly`, `naturalistic`, `flat-cartoon`, `pixel` or `stylised-3d`, the bible's `axes.rendering` values; only `pixel` changes anything, below). The sheet import path follows it ([sheet-import.md](sheet-import.md#style-profile)), and so do `stage`'s image kinds (`still`, `sprite-strip`): when `style` sets `alpha`, `color`, `edges` or `rendering`, each candidate is matted, resampled with the style's edges and run through the same `apply-style` step before QA judges it, so QA, the contact sheet and `pick` all see the styled image; its provenance records the resolved style (`parameters.style`) and the `apply-style` step. A palette rule with no palette of its own uses the bible's. Without those fields (no `style`, or only `style.materials`) `stage` keeps its default post-process: binary alpha snapped to the bible's palette. It is optional, and templates can read it as `{{profile.style}}`.
- **Pixel rendering.** With `style.rendering: "pixel"`, alpha defaults to `binary` and edges to `crisp`, and `stage` and `apply` put each still and sprite-strip candidate back on its true pixel grid before `apply-style` and QA. Image models draw "pixel art" at high resolution with uneven pixel sizes, so each frame first runs through the `regrid` operation ([transform.md](transform.md#operations)): its art-pixel size and offset are detected and the frame is resampled to one colour per art pixel. The art is then placed one art pixel per frame pixel (scale 1), never enlarged, and shrunk only when it is larger than the frame less a 1 px margin. A frame already on its grid, or with no grid to find, is passed on unchanged with the reason recorded. The candidate's provenance `steps` hold the `regrid` step (its `report` gives the `grid`, with `size`, `offset` and `cells`, or `grid: null`, the `reason` and `rejected`, per frame) before `apply-style`. The exact check `pixel-grid` then passes when every frame reached the strip one art pixel per strip pixel, naming each frame left as drawn and why. It fails naming the frame whose grid was not recovered, the frame whose grid was found but refused (not square, or too few pixels matching their cell's colour) or that the detector failed on, or the art that was too large and the scale it was shrunk by (with each frame's reason for having no grid). Measured on 13 generated candidates: no candidate passed before, 9 of 13 pass after at a 64 x 64 frame and 13 of 13 at 128 x 128 ([decisions.md](decisions.md#generated-pixel-art-is-put-back-on-its-grid-by-xpritepixelate-823)). Size the frames for the art the model draws, or the art is shrunk and fails the check.
- **Templates.** `"{{a.b}}"` as a whole string inserts the value of any JSON type; `"{{a.b?}}"` drops the key when the value is undefined; `{{a.b}}` inside a longer string interpolates text. An undefined required value is an error. A required `spec.*` value the spec does not set, in the layout or (when `handoff` lists the `manifest` preset, which renders it) the manifest, is refused as invalid input before any paid call (`stage`, `plan`, `apply`, `look-dev`, and `generate-sheet` against the spec each family hands off with), naming both (`layout.media needs spec.animationFamily`, or `kinds.still.layout.media needs spec.fields.category` for an override); `pick` of a run staged without it is refused the same way.
- **Values available:** `spec.*` (the spec, with its `fields` also merged in), `profile.*` (`values`, `name`, `license`), `bible.version`, `output.*` (`path`, `mediaType`, `extension`, `sha256`, and what the generator adds: `frames`, `anchor`, `bounds`, `palette` for images; imported strips add `jitterPx` and set `palette` only under a palette colour rule), `provenance` (the full record) and `run.*` (`runId`, `candidateId`, `pickedAt`). A sprite strip's `bounds` (`x`, `y`, `width`, `height`) is in frame coordinates: the smallest box, relative to a frame's top-left, that holds the figure in every frame, counting a pixel whose alpha is at or above `style.alpha.threshold` ([handoff.md](handoff.md#a-strips-bounds)).
- **Licences.** `license` is the target's own licence, declared for outputs whose provider grant lets the target relabel them (paid plans that give ownership). `acceptedLicenses` (optional, default none) lists licences the target takes on purpose beyond its own, such as `CC-BY-4.0` when it publishes the credit line (`{{provenance.outputGrant.attribution}}`). Hand-off (`pick`, `write-families`) re-derives the output grant from the provenance's calls and refuses, before writing anything, with exit 7 (`license_refused`) an output whose grant neither allows relabelling nor is listed, and every non-commercial grant. An output made by several calls on routes that do not allow relabelling carries every licence of the most restrictive of them, recorded as one SPDX expression joined with `AND` in sorted order (so the order the calls ran in never changes it); it is accepted when `acceptedLicenses` lists each of those licences, and a refusal names each one it does not list. In hand-off templates `{{profile.license}}` and `{{provenance.license}}` are the licence the output is declared under, so a template never relabels.
- **Provenance.** Every pick carries its full provenance record into the target. `layout.provenance`, when set, writes it as its own file at that path; the template can also embed `"{{provenance}}"`; with neither, it is written beside the media file as `<media path>.provenance.json`. The record names each absolute path it holds (a reference's, a key pose's, a call input's) relative to its own directory, the provenance file's or else the embedding manifest's, with `/`. A file outside the target (a contact sheet imported from a download folder) is named by its file name, as `name`, beside its `sha256`, never by a path that climbs out of the target. A bible reference's path is resolved against the bible's folder before it is judged; a relative sheet or reference path whose folder the record does not name is named by its file name. The media's mark carries the sha256 of those calls and is embedded before the media's sha256 is known, so a layout whose provenance file, or embedding manifest, sits in a folder named from `{{output.sha256}}` (the default `<media path>.provenance.json` does when the media's folder is) is refused as invalid input (exit 2) before anything is written; name that folder from the spec. `{{output.sha256}}` in a file name is fine. The record holds the models, route, prompt, parameters, reference hashes, seed where supported, request IDs, times, cost, provider terms, bible version and license, `referenceLicenses` (`path`, `role` and `license` of each reference, each the reference's own licence or the bible's; they record terms and gate nothing), the combined `outputGrant` (`license`, `plan`, `commercial`, `relabel`, `attribution`; the most restrictive grant over all calls wins), plus every call with its own `outputGrant`. Each call marks `costSource` (`provider` or `estimate`) and `requestIdSource` (`provider`, or `local` when the gateway reported no ID and Assetgrove generated one).
- **Project root.** Reference paths in shared files (the anchors, identity images and perspective sample of `BIBLE.md`), and the images a request names (a spec's `keyPose`, an identity-eval case's `image`, fix-frame's `--key-pose`), must resolve inside the project root, with symlinks resolved. The root is the nearest ancestor of the naming file's directory (the cwd for `--key-pose`) holding `.git` or `.assetgrove`, else that directory. The walk stops below the home directory, which is never a project root (as in settings), so a dotfiles repository at the home directory does not open every file under it; a bible with no project marker may reference only files beside or below it. A path outside it is invalid input (exit 2) before any provider call.
- **Review.** Assetgrove always sets the field at `review.path` to `review.pending` and never writes another value there.
- **Validator.** Run in the target directory after the pick is written, with `{{manifest}}` and `{{media}}` replaced by the written paths. A non-zero exit is reported as a rejection.
- **Hand-off presets.** `handoff` lists the presets that write what the target reads, in order: `[{ "preset": "manifest" }]` when absent. An entry may name the `kinds` it hands off; one that names none hands off the kinds its preset supports. See [Hand-off presets](#hand-off-presets).
- **Media.** Each output declares its own media type and extension; `.gitattributes` in the target decides what Git LFS stores.
- **3D detail levels and tiers.** `model3d.lods` declares the detail-level chain: each level's `triangleRatio` of the full model and the `minScreenHeight` it shows down to. `model3d.budgets` may also nest by class, and a spec with no `tier` reads its class's budgets. `model3d.tiers` declares each quality tier's budgets (`triangles`, `textureMaxPx` and, optionally, `materials`, `bones` and `lods`), either directly or nested by class. A tier may also set `fur: false`. `model3d.lodQa.silhouette` sets the level QA tolerance, and `model3d.handoff.lods` (`embedded` or `files`) sets how the levels are packaged. `assetgrove lod` makes the chain and the tier renditions within these budgets ([characters-3d.md](characters-3d.md#detail-levels-and-tiers)).
- **Spend.** An optional `spend` object, `{ "dailyLimitUsd": 10, "workItemLimitUsd": 5 }`, sets the cross-run spend limits below. Each is a non-negative USD amount.

### Kind-specific layout

`kinds.<kind>.layout` overrides paths for assets of that kind only. It requires a `media` string and optionally a `manifest` string; an omitted `manifest` inherits `layout.manifest`. Every other kind continues to use the top-level `layout`. `layout.provenance` remains global, and the global manifest template is still used.

For example, a profile can hand off icons through the built-in `still` kind without an animation family, while `sprite-strip` keeps the animation-family paths shown above. Add this block to that profile:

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

An icon spec can then be `{ "kind": "still", "assetId": "acorn" }`. If the global manifest includes `animationFamily`, make that value optional (`"animationFamily": "{{spec.animationFamily?}}"`) so the manifest does not require it for icons. Other required spec values in the selected layout and manifest are still checked before any spend, with exit 2 `invalid_input` naming the template field and missing spec field.

Each override path must stay under the library root. Loading a profile refuses an escaping override as invalid input, naming the kind and the `media` or `manifest` field. The load check fills `{{profile.*}}` from the profile's `values` and `name`, so a profile value that leads outside is refused there too; values known only at hand-off are checked again before spend and when the hand-off writes. The root is the explicit `library.root`, or the prefix derived from the top-level `layout.media`; overrides do not change it. A profile with an override and neither is refused when it loads, naming `kinds.<kind>.layout.media`. `init` writes only the top-level layout and no kind override.

## Audio

An optional top-level `audio` block sets what the audio kinds' masters are made to and checked against (see `docs/PRD-audio.md`). Every field but `loudness` has a default.

| Field                | Meaning                                                                                                                                          | Default                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| `sampleRate`         | Hz, an integer of at least 1000.                                                                                                                 | 44100 (Godot's mix rate)                  |
| `bitDepth`           | `"8"`, `"16"`, `"24"`, `"32"`, `"32f"` or `"64"`.                                                                                                | `"16"`                                    |
| `channels`           | `{ sfx, ambience, music }`, each `mono` or `stereo`.                                                                                             | `sfx` mono; `ambience` and `music` stereo |
| `loudness`           | `target` (LUFS), `tolerance` (LU), `truePeakCeiling` (dBTP), `encoderHeadroom` (dB); optional `music`, `ambience`, `sfx` blocks.                 | none                                      |
| `durationToleranceS` | Seconds a track or cue may sit from its brief's duration.                                                                                        | 0.5                                       |
| `silenceLimitMs`     | The most leading or trailing silence an `sfx` may keep, in milliseconds.                                                                         | 50                                        |
| `setSpreadLu`        | LU a variant set's member may sit from the set's median loudness.                                                                                | 2                                         |
| `delivery`           | `formats` (`wav`, `vorbis`, `opus`, `aac`) and `masterInSourceOnly`: what the target ships of a picked sound; see [audio.md](audio.md#contract). | `{ "formats": ["wav"] }`                  |

`loudness` has no default, because a loudness target is a decision about the game, not a property of audio. A request of an audio kind on a profile without `audio.loudness` is refused at plan (exit 2, `invalid_input`) with a message naming the block, before any spend. A headless setup may set it in the [developer settings](settings.md) as `audio.loudness` instead; the profile's own block wins when both exist. `init` asks for the block and offers the EBU R128 reference, -23 LUFS integrated and a -1 dBTP true-peak ceiling ([EBU R 128](https://tech.ebu.ch/publications/r128)); it never writes it. The block may also set `target`, `tolerance` and `truePeakCeiling` for one kind, in a `music`, `ambience` or `sfx` block; each falls back to the block's own value, and `encoderHeadroom` stays block-wide. The kind's values set its master's gain and what `audio:loudness` and `audio:true-peak` judge. An unknown field, or a value out of range, is refused naming `audio.<field>`.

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

- `sfx`: `brief` and `maxDurationS` (above 0, at most 30). The master is trimmed, faded and gained to `loudness.target` by its maximum momentary loudness. A member of a variant set (five footsteps, three impacts) also sets `subject` and `variant`, a whole number from 1 to 99: its `assetId` must then be `<subject>-NN` (`footstep-03`), so the set's member ids and their order are fixed by the specs; any other id is refused naming the one it must have. `audit <folder> --checks loudness` judges each set, the members sharing a subject, by `audio:set-loudness`: every member within `setSpreadLu` of the set's median.
- `ambience`: `brief` and `loopS`, the loop length in seconds. The master has exactly `floor(loopS x sampleRate)` frames.
- `music`: `brief` and `form`, `track` or `cue`; `durationS`, required unless the track sets `loop`; `loop` as `{ bpm, bars, beatsPerBar }`, a track only (a cue is refused with it). `instrumentation`, `sections`, `theme`, `bpm`, `meter` and `key` are optional, sent in the prompt and recorded as requested, never measured.
- A spec's `maxDurationS`, `loopS` and `loop` are checked against the master's measured length; the candidate's `fields.audio` records the steps run, the master's format and loudness, and, if a step refused (a gain that would pass the true-peak ceiling), `refused`, which fails `audio:loudness`. An `sfx` shorter than the 400 ms momentary window skips `gain`, and true peak alone judges it.

## Library

An optional `library` block says where the asset library sits and what it is called; every field is optional.

- `root`: a path inside the target. Default: the static directory prefix of `layout.media` (the part before the first `{{`), else the target root.
- `game`: the game id, the first segment of `asset://` addresses. Default: a slug of `name`.
- `log`: `false` turns `log.md` off. Default `true`.

The hand-off writes the card `<assetId>.md`, `<assetId>.review.json`, an `index.md` in every folder from the library root down, and a line in `log.md`; see [library.md](library.md). `assetgrove migrate --kind target-profile` moves a `/1` profile to `/2`; nothing else changes.

## Hand-off presets

```json
"handoff": [{ "preset": "manifest" }]
```

Every hand-off (`pick`, a 3D `pick` and `write-families`) goes through one path:

1. Each entry's `options` is validated against its preset's options schema. An unknown preset, an invalid option, an empty list or an empty `kinds` is invalid input (exit 2 `invalid_input`), and nothing is written. Then the entries that apply to the asset's kind are chosen (below); only they run, in the list's order. A kind no entry applies to is invalid input too.
2. The media, its sidecars and its provenance are written, together with each preset's files. Every path is checked before anything is written.
3. Each preset checks what it wrote by reading it back. A failed check exits 6 `handoff_check_failed`; with `--json`, `error.problems` lists each problem as `{ preset, problem }`. The validator does not run, and the pick is not recorded in the run.
4. The approved validator runs.

| Preset          | Options                                                                                                  | Writes                                                                                                                                                                        | Checks                                                                                                                                                        |
| --------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifest`      | none                                                                                                     | the `manifest` template rendered at `layout.manifest`, with the field at `review.path` set to `review.pending`                                                                | the file reads back as written, parses as a JSON object, and holds the pending value at `review.path`                                                         |
| `atlas-json`    | `shape`: `hash` (default) or `array`                                                                     | sprite-atlas JSON beside the strip: frames `<assetId>_<nnn>`, `meta`, `animations`                                                                                            | shape, size, rectangles, frame count, image path, tag coverage; see [handoff.md](handoff.md)                                                                  |
| `aseprite-json` | `shape`: `array` (default) or `hash`                                                                     | the same plus `duration` per frame and `meta.frameTags`                                                                                                                       | the same checks                                                                                                                                               |
| `atlas-pack`    | `index` (default `atlas/sprites.json`), `maxSize` (default 2048), `padding` (default 2)                  | every strip and still handed off through it, packed onto shared pages `<index>-<n>.png`, and a TexturePacker multi-pack index                                                 | pages within `maxSize`, rectangles inside their page, this hand-off's frames in order, timed and pixel-equal; see [handoff.md](handoff.md#packed-atlas-pages) |
| `unity`         | `project` (default the target), `pixelsPerUnit` (default the profile's `camera.pixelsPerUnit`, else 100) | a sprite, still or tile sheet's `.meta` beside it: Multiple sprite mode, one sprite per frame or cell, pivots at the pin point; nothing for a 3D model, which glTFast imports | the YAML, GUID, sprite names, IDs, rectangles, pivots and settings; see [handoff.md](handoff.md#unity)                                                        |
| `tiled`         | none                                                                                                     | a tile sheet's `.tsx` beside it: the grid, animated tiles and, for a terrain sheet, a Wang set of the autotile's corners or sides                                             | Tiled's tileset rules, and the grid, animations and Wang set against the sheet; see [handoff.md](handoff.md#tiled)                                            |

A layout that writes another file over the manifest, such as a `layout.provenance` equal to `layout.manifest`, fails the `manifest` check.

### One profile for a whole game

An entry applies to a hand-off when its `kinds` lists the asset's kind. An entry without `kinds` applies to every kind its preset supports: `manifest` supports every kind, `atlas-json` and `aseprite-json` strip kinds (`sprite-strip`), `atlas-pack` image kinds (strips, stills and the tiles pack's sheets), `unity` image and model kinds, `tiled` image kinds (writing only for a tile sheet), and a pack's preset the kinds its pack says ([extensions.md](extensions.md#engine-presets)). So one profile hands every kind of a game off, each through its own presets. This one, for a Godot game with strips, stills, tile sets, 3D models and sounds, packs strips and stills onto shared atlas pages but not the tile sheets, which the TileSet reads whole:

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

A preset supports kinds by name and trait, not by what one output carries: `godot:tile-set` supports the tiles pack's kinds and `godot:gltf` the kinds that declare `media: "model"`, so another pack's sheet kind, or a kind that writes a `.glb` without declaring it, runs through them only from an entry whose `kinds` names it. When a hand-off leaves out such an entry and only presets for every kind (such as `manifest`) run, its result lists a warning under `handoffWarnings` naming each entry left out, and `pick` prints it: the warning says which hand-off it does not make.

A hand-off's result lists under `handoff` the presets that ran. `atlas check` compares an `atlas-pack` entry that names `kinds` only with the picked sprites of those kinds. Before any paid call, the manifest template is checked against a spec only when the `manifest` entry applies to its kind. `assetgrove doctor` and the replacement preview still ask every preset of the profile: they read the project, not one asset.

## Spend limits across runs

A run's `--cap` bounds that run alone, and may only lower the settings' `caps.runUsd`. A spend ledger, `<stateDir>/spend.jsonl`, bounds what all runs spend together: every paid call, in every command and over MCP, reserves its estimate in the ledger before it is made and settles at its actual cost after, recording its route (`provider:operation:model`), work item, cost and time. Before each call, and for the whole forecast before a run's first call, two caps from the developer settings ([settings.md](settings.md#caps-and-ledger)) are checked beside the run's cap:

- **Daily** (`caps.dailyUsd`, $10 by default): spend over the last 24 hours, by every run that uses the ledger.
- **Work item** (`caps.workItemUsd`, $5 by default): all spend recorded under one work item, such as a task, a ticket or a session label. It applies only when a work item is named.

A call or run that would cross either limit is refused before any provider call with exit 3 (`cap_refused`). The message names the limit, what is already spent against it and what is left; with `--json`, `error.limit` holds `name` (`daily` or `work-item`), `workItem`, `limitUsd`, `spentUsd`, `requestedUsd` and `ledger`. `--dry-run` reports the spend left under each limit in `spend.limits` (and `withinLimits`), and exits 3 when the forecast does not fit what is left.

The work item is named by `--work-item <label>` or `ASSETGROVE_WORK_ITEM`; with none, only the daily cap applies. The target profile's `spend.dailyLimitUsd` and `spend.workItemLimitUsd` lower the daily and work-item caps and never raise them; the limit's `source` is `profile` when the profile's value applies and `settings` otherwise. An invalid value is invalid input (exit 2). The ledger is append-only JSON Lines; concurrent runs order their reservations by their appends and never reserve past a limit together. A reservation never settled (a run that crashed) keeps its estimate. The ledger holds no keys or prompts.

Scripted runs (`--provider-script`) are not real spend, so they are excluded: their calls are never written to the ledger and the limits never refuse them, while the run's own `--cap` still applies. A dry run with a script still prints the limits, with `spend.counted` false. Whether a provider is paid comes from its adapter's billing, never its name: the gateway and Tripo are paid, and the scripted adapter is free unless its script sets `paid: true`. A paid call to a provider with no declared `limit` is refused with exit 3 (`provider_limit_undeclared`).

## Relightable materials

`style.materials` opts a world into normal, height/depth, emissive, roughness/wetness and wind/flow channels, native 1×/2× (optional 4×) renditions, temporal bounds, target compression and lit-preview commands. Per-asset derivation sources stay separate from the world profile. See [materials.md](materials.md) for the `assetgrove materials` command, encoding, provenance and target command contracts.

### Relightable materials

The optional `style.materials` data is validated against the material profile schema. The `materials` command defaults to all standard channels (`normal`, `height`, `emissive`, `roughness`, `wind`), scales `[1, 2]`, and a flicker bound of `0.03` when settings are absent. `channels` can omit any channel or be empty; `scales` may additionally include 4. This does not cause ordinary generation commands to run materials automatically.

Per-channel `encoding` declares `unorm8` and an ordered normalized `range`. `compression` declares the format (`ktx2` or `basis`, delivered in KTX2), version and argv command; `preview` declares its version and argv command. `lightRig` is target-owned JSON data consumed by the preview renderer from the material report. No target light rig is available yet; tests use an explicit synthetic rig. Commands never use shell interpolation and have bounded runtimes. See [materials.md](materials.md) for derivation inputs, defaults, rendition limits and `--dry-run` cost forecasts.

### Release policy

An optional `release` section says what a release delivery (`assetgrove deliver` without
`--preview` or `--draft`, given this profile with `--profile`) requires beyond selecting no
placeholder version, which is always refused ([transform.md](transform.md#the-release-gate)):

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

`requireApproval` refuses a selected version whose status is not `approved`. Each
`licenseWindows` entry names one SPDX licence id (or `id WITH exception`, parsed as the card's
licence is, so a typo such as `mit` or an `AND`/`OR` expression is refused when the profile is read)
and an optional `from` and `until` date (`YYYY-MM-DD`,
both inclusive, `from` on or before `until`). `timeZone`, an IANA zone name, is required when
`licenseWindows` is set: the delivery date is the calendar date in that zone at delivery time, so
choose the licence's zone, not the machine's. The asset card's `license` is read as an SPDX
expression and checked as [transform.md](transform.md#the-release-gate) describes: a card with no
licence, or one that does not parse, is refused. Unknown fields, malformed dates, an unknown zone
and windows without `timeZone` are refused when the profile is read, naming the field.

### Project rules

An optional `rules` array declares data-only constraints. Every rule has a unique
`id`, a `kind`, and `severity` (`error` by default, or `warning`). Unknown rule
fields are refused. Rules cannot supply executable hooks or configuration.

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

Required fields use dot-separated own-property paths. Missing, null and empty
string values fail; `values`, when supplied, compares exact scalar values. Label
rules check card `tags`. Media metrics are `bytes`, `width` and `height` and use
an inclusive maximum. The evaluator reports the rule, asset, severity, evidence
source and `passed`, `failed` or `unavailable` status; unavailable evidence is
never guessed from a declaration.

Planning enforces required spec errors before paid calls. Its result and forecast
report `ruleFindings`, including warnings and unavailable card/media evidence;
planned frame dimensions are not measurements. CLI plan dry runs include these
findings in both JSON and human output.

Hand-off evaluates the spec, resulting card (including tags), and available media
measurements before writing a pick. Library checks evaluate the same rules against
the stored card and measured media, alongside the existing licence and format
checks; spec evidence is unavailable there. Each finding identifies its rule,
asset, severity, evidence source and status. An error with failed evidence blocks a write or fails the library check;
a warning reports the same finding without blocking. Unavailable evidence remains
explicit rather than being treated as a pass. A rule failure leaves no partial
pick, and CLI and MCP writes share this enforcement path.

Card edits and descriptions check the resulting card and existing media before
writing. They use the standard project profile when present; `card describe` also
honors its explicit profile. Standalone libraries without a profile keep their
existing behavior. Missing media and unresolved LFS objects leave media evidence
unavailable. Byte budgets count the final marked and signed file at hand-off.

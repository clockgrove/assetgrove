# Assetgrove commands

One section per command: its usage, what it does, and the MCP tool that serves it with that tool's arguments. `assetgrove <command> --help` prints the full rules. Every command takes `--help`; every command except `mcp` takes `--json`.

## How paid commands run

A paid command (one `estimate` takes) runs in two steps.

- **Plan step.** `--dry-run` prints the request's WorkPlan: `jobs`, `candidates`, `forecastUsd`, `capUsd`, `capSource`, `paid`, `inputs` hashes, `options`, the request `digest` and `runDir`. It spends nothing, adds no ledger entry and writes nothing. Its only provider call is an ElevenLabs route's account read, which needs that key. `estimate` returns the same document.
- **Real run.** A person confirms the spend. Any of these answers: headless settings, a record at `<configDir>/confirmations/<hex>.json`, an MCP client's form or the TTY prompt. Otherwise it exits 8 `confirmation_required` with `error.confirmation` and `assetgrove confirm <hex>`.
- The run lives in `r-<first 16 hex of the digest>` under `--runs` (`--out` for `apply`): `request.json`, a `lock`, `calls/<callKey>.json` per call, `state.json` and `run.json`. A lock a live process holds exits 2 `run_in_progress`.
- Repeating a finished request returns its run with `reused: true` and no provider call. Repeating an interrupted one pays only for the calls its journal lacks. `--round` (default 1) is part of the digest, so a new round is a new run.
- Caps: see [Environment](../SKILL.md#environment).
- The run's first call is the prompt policy's model check when the request carries prompt text. It fails closed: exit 4 when its call fails, exit 2 `route_unavailable` when nothing serves the decisions role.

[Commands](../SKILL.md#commands) lists which commands write into the target. Where a section says a person confirms, a [delegation](../SKILL.md#delegation) may answer within its scopes.

## Setup

### `init`

```text
init --directory <target> --profile-preset <id> --style-preset <id> --world <name> [--harness claude-code] [--providers <adapterId,...>] [--overwrite] [--json]
```

Sets up a target repository and returns the steps a person takes next. Never interactive. Calls no model and spends nothing.

- Writes the target profile, `.assetgrove/profile.json`, from preset `sprite-32` or `sprite-64`.
- Writes the style bible, `.assetgrove/art-direction/BIBLE.md`, and its presets, from preset `cozy-storybook`, `flat-cartoon-kids` or `dark-gritty-isometric`.
- Writes the prompt template, the `art-direction` skill in `.claude/skills/` and `.agents/skills/`, and `.gitignore` rules for the output folders.
- Writes one marked block of Git LFS, `text eol=lf` and union-merge rules in `<library.root>/.gitattributes`.
- Idempotent. A differing file exits 2 `invalid_input` with `conflicts` unless `--overwrite`. A tracked key exits 2 `key_tracked`, and a folder outside Git exits 2 `git_required`. Each writes nothing.
- Never commits, runs `git lfs install`, or writes a key, the settings file or a harness config.

It returns:

- `steps` (`{id, status, detail}`): the guard, files, Git LFS, the key recipe for `--harness` (`claude-code`, `claude-code-cloud`, `copilot-cli`, `codex`, `other`), `settings` (call `settings_change`), `spend-check` and notices.
- `bibleQuestions` to draft the bible with the developer, and `audioQuestions` for `audio.loudness`, which has no default.
- `providers`: each route's operation, host, provider terms and retention.
- `adapters` of listed packs (ids `--providers` accepts), `packSettings` with their defaults (never written), `files`, and `delegation` when one is set.

MCP tool: `init`, arguments `directory`, `profilePreset`, `stylePreset`, `world`, `harness`, `providers`, `overwrite`.

### `bible`

```text
bible describe --bible <BIBLE.md> [--json]
bible preset --bible <BIBLE.md> --preset <preset> [--json]
```

`describe` validates a bible and prints its art constitution as JSON. `preset` rewrites the bible's look and tone from a preset (`cozy-storybook`, `flat-cartoon-kids`, `dark-gritty-isometric`) and keeps its palette, anchors and identity locks. `apply` then refuses plans made from the earlier bible. Calls no model and spends nothing. See the [BIBLE.md reference](https://github.com/clockgrove/assetgrove/blob/main/skills/art-direction/references/bible-format.md).

MCP tool: `bible`, arguments `action`, `bible`, `preset`.

### `migrate`

```text
migrate <file> --kind <kind> [--json]
```

Adds the format line of `--kind` (`target-profile`, `style-bible`, `style-preset`, `recipe` or `settings`) to a file that has none, and moves an older target profile forward, in place. Markdown keeps its front matter comments, key order and prose. A current file is not written. A newer or mismatched format exits 2. Returns `file`, `kind`, `status` (`added`, `migrated` or `current`), `from` and `format`. Local.

MCP tool: `migrate`, arguments `file`, `kind`.

### `settings`

```text
settings <path|show|check> [--json]
```

Reads the developer settings and changes nothing.

- `path`: the settings file, whether it exists, and the config and state directories.
- `show`: the settings with every default filled; per provider, the key variable's name and whether it is set, never a key.
- `check`: per provider, whether a key is present, whether a limit is declared and verified, `settle` (`reported` or `declared`) and `reconcile` (`lookup` or `unavailable`). With a refused environment variable, it lists it and reads no provider.

MCP tool: `settings`, argument `action`.

### `settings change`

```text
settings change [--run-usd <usd>] [--daily-usd <usd>] [--work-item-usd <usd>] [--provider <id> --limit-kind <kind> [--limit-usd <usd>] [--limit-period <period>] [--accept-unlimited]] [--acknowledge-holds <hold>...] [--acknowledge-blobs <blob>...] [--json]
```

Proposes a change that only a person's confirmation writes. It covers the caps, one provider's `limit` and spend holds to acknowledge (`spend.acknowledgedHolds`). It also covers `keyGuard.acknowledgedBlobs`: Git blob ids of tracked files a person has checked hold no live key.

- `--limit-kind` is `key-budget`, `team-budget`, `project-hard-limit`, `workspace-limit`, `prepaid` or `unlimited`. `unlimited` is written only with `acceptUnlimited`; otherwise the result lists it under `notWritten`.
- An MCP client's form writes the values the person submits. Otherwise it exits 8 and saves the request for `assetgrove confirm <hex>`. Headless settings exit 8 and write nothing.
- An unknown provider or hold id exits 2 before anything is asked.
- A write changes only those fields, each with a `confirmedBy` entry. Returns `{id, method, path, written, notWritten}`.

MCP tool: `settings_change` (marked as requiring the person), arguments `runUsd`, `dailyUsd`, `workItemUsd`, `provider`, `limitKind`, `limitUsd`, `limitPeriod`, `acceptUnlimited`, `acknowledgeHolds`, `acknowledgeBlobs`.

### `extensions`

```text
extensions [--json]
```

Lists core, then each extension the settings' `extensions` list loaded, as `{name, package, version, entry, kinds, presets, adapters}`. An extension loads only when the settings list its package and it resolves from the project. Its declared `api` must also match, and Git must not track its entry. Otherwise every command exits 2 `extension_unavailable`, `extension_refused` or `extension_conflict`. See [docs/extensions.md](https://github.com/clockgrove/assetgrove/blob/main/docs/extensions.md). Local.

MCP tool: `extensions`, no arguments.

### `extensions setup`

```text
extensions setup <name> [--json]
```

Runs the setup of the loaded extension `<name>`, such as the search model download. Each download is pinned to a version and sha256 the extension ships and lands under `<stateDir>/models`. A mismatch deletes the file and exits 4. An unknown name, or an extension with no setup, exits 2. Free.

MCP tool: `extensions_setup`, argument `name`.

### `doctor`

```text
doctor --profile <profile.json> [--target <target directory>] [--json]
```

Lists hygiene problems of the target under `findings`: `{code, path, line?, problem, correction, presets}`. Each hand-off preset with a doctor (the Godot pack's) checks the target; a preset whose doctor fails is listed under `errors`. Core adds:

- `lfs-rules-outdated`: Git does not send every media type of init's `.gitattributes` block to LFS. Run `init` again.
- `provider-account`: a provider's account plan is one Assetgrove refuses (ElevenLabs' free tier) or cannot be read.
- `restricted-media-tracked`: Git tracks a private or local asset's media in a repository the settings call public.

Read-only; exits 0 with or without findings.

MCP tool: `doctor`, arguments `profile`, `target`.

## Generating

### `plan`

```text
plan --spec <spec.json> --bible <BIBLE.md> --profile <profile.json> --out <plan.json> [--brief <brief.json>] [--run-options <run-options.json>] [--template <template.md>] [--identity-mode <off|shadow|enforce>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Compiles a reviewable generation plan (`assetgrove-plan/1`) into `--out`. Never generates images.

- The compiler model writes the prompt and negatives in one call, recorded in the run's `compiler.json`. Without a provider, a marked template fallback is recorded.
- `--run-options` holds only `candidates`, `seed`, `strictness`, `exploration` and `capUsd` (exit 2 otherwise).
- The forecast covers every call the later `apply` makes too.

Show the person the plan's prompts, clamps and forecast.

MCP tool: `plan`, arguments `spec`, `bible`, `profile`, `out`, `brief`, `runOptions`, `template`, `identityMode`, `workItem`, `runs`, `round`.

### `apply`

```text
apply <plan.json> [--out <runs directory>] [--note <text>] [--work-item <label>] [--provider-script <module>] [--round 1] [--dry-run] [--json]
```

Generates exactly a saved plan, staged under `--out` (default `.assetgrove/runs`).

- A changed input exits 2; changed routes, estimates, output grants or cap exit 2 `plan_changed`.
- The plan's prompts pass the prompt policy before any spend (exit 9).
- The plan's spend confirmation covers one default-round `apply` while its inputs match and the forecast is not higher. Any other `apply` asks again.
- Needs `AI_GATEWAY_API_KEY` or `--provider-script` (exit 4).

MCP tool: `apply`, arguments `plan`, `out`, `note`, `workItem`, `round`.

### `stage`

```text
stage --spec <spec.json> --bible <BIBLE.md> --profile <profile.json> [--candidates 4] [--note <text>] [--cap <usd>] [--runs .assetgrove/runs] [--work-item <label>] [--provider-script <module>] [--round 1] [--dry-run] [--json]
```

Generates candidates within the cap and stages those that pass QA, with reasons and provenance. Image kinds call the gateway.

- Filtered candidates stay in the run (`run.json`'s `rejections`), listed under `filtered` and tinted in `contact.png`. None passing exits 5.
- A `sprite-strip` spec needs an approved `keyPose`.
- A `character-3d` spec makes rigged, animated `.glb` candidates from the subject's approved turnaround, through Tripo (`TRIPO_API_KEY`). A `prop-3d` spec makes static `.glb` props sized by `heightM` or a `bounds` box.
- Every `.glb` candidate, here and from `rig`, `lod` and `look-dev`, gets core's model checks. See [characters-3d](https://github.com/clockgrove/assetgrove/blob/main/docs/characters-3d.md#cores-model-checks).

MCP tool: `stage`, arguments `spec`, `bible`, `profile`, `candidates`, `note`, `cap`, `runs`, `workItem`, `round`.

### `stage-source`

```text
stage-source --source <file> --spec <spec.json> --profile <profile.json> [--runs .assetgrove/runs] [--digital-source-type <IPTC code or URI>] [--origin <origin.json>] [--json]
```

Stages a file the developer already has as candidate `c1`, with no model call, no key and no spend. The spec's kind decides what the file is:

| Kind                                | File                                                                 | Staged as                                                                                                   |
| ----------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| strip (`sprite-strip`)              | Aseprite                                                             | The frames of the tag named `animationFamily` (every frame when untagged), layers composited.               |
| single frame (`still`)              | PNG, JPEG or WebP                                                    | The pixels as drawn, as a PNG.                                                                              |
| audio (`sfx`, `ambience`, `music`)  | WAV, Ogg or M4A                                                      | The kind's WAV master, which must pass the kind's checks (exit 2). Ogg and M4A need `audio.ffmpeg`.         |

An image's canvas must match the spec's `frames` size, else the profile's (exit 2). Declare `--digital-source-type` (`algorithmicMedia` or `digitalCreation`), or `pick` refuses it. `--origin` records an origin as `import` takes it.

MCP tool: `stage_source`, arguments `source`, `spec`, `profile`, `runs`, `digitalSourceType`, `origin`.

### `render-sprite`

```text
render-sprite --model <model.glb> --spec <spec.json> --profile <profile.json> [--runs .assetgrove/runs] [--digital-source-type <IPTC code or URI>] [--json]
```

Renders a `.glb` at the profile's `camera` into candidate `c1`: a `still` spec gives the rest pose, a `sprite-strip` spec the clip named its `animationFamily`. The profile's style applies. The ground point is recorded as `fields.groundPoint`. A profile without a camera, a missing clip, or a model that does not fit the frame exits 2; the scale is never changed. The source type is `--digital-source-type`, else the `.glb`'s, else undeclared. Spends nothing. See [rendered sprites](https://github.com/clockgrove/assetgrove/blob/main/docs/rendered-sprites.md).

MCP tool: `render_sprite`, arguments `model`, `spec`, `profile`, `runs`, `digitalSourceType`.

### `materials`

```text
materials --albedo <painted.png> --spec <spec.json> --profile <profile.json> --derivation <derivation.json> --out <directory> [--cap <usd>] [--work-item <label>] [--digital-source-type <IPTC code or URI>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Derives the material channels `style.materials` requests from a painted albedo and checks them. It writes renditions into `--out`, runs the target's compression and lit-preview commands, and judges the images with vision QA. Each command needs an approval of its hash, as `pick`'s validator does (exit 8). Rejected materials exit 5. See [materials](https://github.com/clockgrove/assetgrove/blob/main/docs/materials.md).

MCP tool: `materials`, arguments `albedo`, `spec`, `profile`, `derivation`, `out`, `cap`, `workItem`, `digitalSourceType`, `runs`, `round`.

### `turnaround`

```text
turnaround --subject <id> --photo <file>... --bible <BIBLE.md> --profile <profile.json> [--candidates 3] [--cap <usd>] [--max-halo <fraction>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Turns a subject's photos, scene photos included, into turnaround candidates, one image call each. Each candidate is a sheet of four views (front, three-quarter, side, back) in the bible's look. A flat subject gets no side view.

- Each sheet is cut into views and matted. A candidate is rejected when:
  - a cell is empty;
  - a figure touches its cell's edge;
  - a matte leaves a background edge (`--max-halo`, default 0.005);
  - a view shows more than the subject (`turnaround:not-subject`).
- Writes each candidate's sheet, views, `turnaround.json` and `contact.png`. Exits 5 when none passes.
- Photos go only to the turnaround route's provider. Records name each by label and sha256, never path.

See [turnaround](https://github.com/clockgrove/assetgrove/blob/main/docs/turnaround.md).

MCP tool: `turnaround`, arguments `subject`, `photo` (array of paths), `bible`, `profile`, `candidates`, `cap`, `maxHalo`, `workItem`, `runs`, `round`.

### `vary`

```text
vary --run <run> --candidate <id> [--count 4] [--cap <usd>] [--runs .assetgrove/runs] [--work-item <label>] [--provider-script <module>] [--round 1] [--dry-run] [--json]
```

Makes variations of one still candidate: one reference-guided edit each, with fresh seeds. Writes `v<n>.<ext>`, `contact.png` and `compare.png` into its own run, and reports each variation's `outsideChange`. Variations are not QA-filtered.

MCP tool: `vary`, arguments `run`, `candidate`, `count`, `cap`, `workItem`, `runs`, `round`.

### `request-change`

```text
request-change <address> --region "<x,y,w,h|mask=PATH|t=START,END> [frame N|view N] [ref PATH]... : <note>" [--region ...] [--keep-rest] [--candidates 2] [--bible <path>] [--cap <usd>] [--runs .assetgrove/runs] [--work-item <label>] [--provider-script <module>] [--round 1] [--dry-run] [--json]
```

Makes candidates of a new version from regions marked on an asset's current version. A box is pixels, or percent when every value ends in `%`.

| Asset            | Regions                     | Job                                                                                                   |
| ---------------- | --------------------------- | ----------------------------------------------------------------------------------------------------- |
| image            | box or `mask=PATH`          | A masked edit when the `edit` route's adapter declares `mask` (core's `openai` and `scripted` do); else a whole-image edit. |
| strip            | every region names `frame N` | `fix-frame`'s path, one edit per frame.                                                               |
| 3D (`.glb`)      | every region names `view N` | Another round of the 3D kind with the note. Needs `--bible`.                                          |
| audio            | `t=START,END` in seconds    | Another round of the kind from its brief, with the notes.                                             |

Mixed region types, or a region that does not fit the asset, exit 2. Notes pass the prompt policy (exit 9). Each region becomes an `editing` annotation, so the version turns changes-requested. The working file must equal the current version: adopt a hand edit first.

MCP tool: `request_change`, arguments `address`, `region`, `keepRest`, `candidates`, `bible`, `cap`, `workItem`, `runs`, `round`.

## Sheets and animation

### `import`

```text
import --sheet <sheet.png> --profile <profile.json> --asset <id> --tool <name> [--origin <origin.json>] [--spec <spec.json>] [--bible <BIBLE.md>] [--subject <name>] [--hints idle,walk-right,...] [--frames <count>] [--grid <columns>] [--components] [--max-halo <fraction>] [--no-propose] [--propose-labels] [--cap <usd>] [--work-item <label>] [--imports .assetgrove/imports] [--digital-source-type <IPTC code or URI>] [--provider-script <module>] [--lock-bible <BIBLE.md>] [--identity-mode <off|shadow|enforce>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Slices a contact sheet from any tool into frames under `--imports` and removes the background to the profile's style. A vision model proposes animation families in `<import>/grouping.json`, status `proposed`. The person confirms or edits them, and `write-families` writes them.

- `--no-propose` skips the grouping call.
- `--frames` refuses a sheet that does not slice into exactly that many figures (exit 2).
- `--max-halo` sets the matte limit (default 0.005 of edge pixels).
- With `--lock-bible`, a locked subject's sheet is scored against its identity lock, unless `--identity-mode off`.
- With `--bible`, the bible's text makes the first call the prompt-policy check.
- `--origin` records a human-made or third-party origin. A person writes a third-party supplier's `terms`; hand-offs exit 7 unless they allow the use. See [supplier terms](https://github.com/clockgrove/assetgrove/blob/main/docs/sheet-import.md#supplier-terms).

**With `--spec`.** A `sprite-strip` spec still imports a contact sheet; its `fields` reach every family written. A kind that imports, such as the tiles pack's `tiles:sheet`, takes the file as given with a third-party `--origin`. It stages the file as candidate `c1` for `pick`. What the spec leaves out returns in `fields.read` (exit 2) for the person to confirm; `--propose-labels` has a model propose it (paid). Such a spec refuses the contact-sheet options.

See [sheet import](https://github.com/clockgrove/assetgrove/blob/main/docs/sheet-import.md).

MCP tool: `import`, arguments `sheet`, `spec`, `profile`, `asset`, `tool`, `origin`, `digitalSourceType`, `bible`, `subject`, `hints`, `frames`, `grid`, `components`, `maxHalo`, `noPropose`, `proposeLabels`, `lockBible`, `identityMode`, `cap`, `imports`, `workItem`, `runs`, `round`.

### `generate-sheet`

```text
generate-sheet --spec <spec.json> --bible <BIBLE.md> --profile <profile.json> [--technique <sheet|video>] [--first-frame <image>] [--last-frame <image>] [--cap <usd>] [--imports .assetgrove/imports] [--lock-bible <BIBLE.md>] [--identity-mode <off|shadow|enforce>] [--brief <brief.json>] [--note <text>] [--max-halo <fraction>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Has the model draw a whole animation cycle as one sheet, then imports it as `import` does. A sheet that does not slice into `frames.count` figures exits 5 and is kept.

- `--brief` adds the author's brief. `--lock-bible`, `--identity-mode` and `--max-halo` work as for `import`.
- `--technique video` animates from the spec's `keyPose` (else `--first-frame`, else the identity lock) to `--last-frame`. The approved FFmpeg (`audio.ffmpeg`) decodes the clip and one loop of `frames.count` frames is imported. An undecodable or short clip exits 5. See [the video route](https://github.com/clockgrove/assetgrove/blob/main/docs/sheet-import.md#the-video-route).

MCP tool: `generate_sheet`, arguments `spec`, `bible`, `profile`, `technique`, `firstFrame`, `lastFrame`, `brief`, `note`, `maxHalo`, `cap`, `imports`, `lockBible`, `identityMode`, `workItem`, `runs`, `round`.

### `fill-facings`

```text
fill-facings --target <game dir> --spec <spec.json> --bible <BIBLE.md> --profile <profile.json> [--cap <usd>] [--imports .assetgrove/imports] [--lock-bible <BIBLE.md>] [--identity-mode <off|shadow|enforce>] [--max-halo <fraction>] [--work-item <label>] [--provider-script <module>] [--digital-source-type <IPTC code or URI>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Fills the facings a character lacks for one action, as the profile's `animation.facings` requires. The spec names the character (`subject`, else `assetId`), the `action` and `frames`. Each missing facing is one step:

| Step       | When                                                                     | Cost |
| ---------- | ------------------------------------------------------------------------ | ---- |
| `mirror`   | The opposite facing exists or is generated in this request.               | free |
| `generate` | Nothing can be mirrored, or the facing is in the spec's `generateFacings` (else the profile's `animation.facings.generate`). | one sheet |
| `render`   | A generated facing, when the spec names a rigged `.glb` as `model`. Needs the profile's `camera`. | free |

A mirror source with no declared source type refuses the request. A failed direction is listed with its spend, the others run, and the command exits 5. Writes one import per direction, nothing into the target. See [animation](https://github.com/clockgrove/assetgrove/blob/main/docs/animation.md#filling-a-direction-set).

MCP tool: `fill_facings`, arguments `target`, `spec`, `bible`, `profile`, `cap`, `imports`, `lockBible`, `identityMode`, `maxHalo`, `workItem`, `digitalSourceType`, `runs`, `round`.

### `write-families`

```text
write-families --import <import directory> --target <target directory> [--grouping <import>/grouping.json] [--jitter-bound 1] [--json]
```

Writes one strip and manifest per family of a `confirmed` grouping into the target, review pending, registered within the jitter bound in pixels. The status grants nothing: a person confirms the write of these families and this grouping's digest.

- Runs the target's validator (exit 6) and pick's licence checks (exit 7).
- After a failed write of shared `atlas-pack` pages, `unwrittenInAtlas` names the families to write again.
- A family with no motion template is written undecided; `animation-qa --import` decides it.

Spends nothing. Only a person runs it.

MCP tool: `write_families`, arguments `import`, `target`, `grouping`, `jitterBound`.

### `animation-qa`

```text
animation-qa (--strip <strip.png> --family <name> --profile <profile.json> | --import <import directory> | --action <action> --subject <name> --target <dir> --profile <profile.json> [--bible <bible.md>]) [--out .assetgrove/animation] [--subject <name>] [--spec <spec.json>] [--anchor x,y] [--no-vision] [--cap <usd>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Checks a strip against its motion template, and for loop and continuity on pixels. Vision calls judge identity flicker and holes; `--no-vision` skips them and spends nothing. Writes a QA report, onion-skin sheet and looping preview per family into `--out`.

| Form       | Checks                                                                                                    |
| ---------- | --------------------------------------------------------------------------------------------------------- |
| `--strip`  | One strip.                                                                                                |
| `--import` | Every family `write-families` wrote from that import.                                                     |
| `--action` | Every direction of the action in the library, then the directions against each other. Writes `<subject>-<action>.directions.json`. |

Exits 5 when a check fails, naming its frame or the directions.

MCP tool: `animation_qa`, arguments `strip`, `family`, `profile`, `import`, `target`, `action`, `bible`, `out`, `subject`, `spec`, `anchor`, `noVision`, `cap`, `workItem`, `runs`, `round`.

### `fix-frame`

```text
fix-frame --strip <strip.png> --family <name> --profile <profile.json> --frame <n> (--from <n> | --key-pose <image>) --out <directory> [--subject <name>] [--spec <spec.json>] [--note <text>] [--provenance <strip>.provenance.json] [--bible <BIBLE.md>] [--anchor x,y] [--cap 2] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Regenerates one frame (1-based) with a reference-guided edit from an approved neighbour or the key pose. When the figure's scale is ambiguous, a `fix-scale` decision picks it. Only that frame changes. Writes the strip, provenance and QA into `--out`. A provenance file that is not the strip's own exits 2.

MCP tool: `fix_frame`, arguments `strip`, `family`, `profile`, `frame`, `from`, `keyPose`, `out`, `subject`, `spec`, `note`, `provenance`, `bible`, `anchor`, `cap`, `workItem`, `runs`, `round`.

## 3D

### `rig`

```text
rig --model <model.glb> --provenance <provenance.json> --spec <spec.json> --profile <profile.json> [--runs .assetgrove/runs] [--json]
```

Re-rigs a 3D character on the target's shared skeleton (`model3d.rig`) and generates the clips its gait profiles and motions declare. Checks each clip and the model, and stages a one-candidate run for a person to pick. Spends nothing. Exits 5 when the result fails QA.

MCP tool: `rig`, arguments `model`, `provenance`, `spec`, `profile`, `runs`.

### `lod`

```text
lod --run <run dir> --candidate <id> [--profile <profile.json>] [--runs .assetgrove/runs] [--json]
lod --model <model.glb> --provenance <provenance.json> --spec <spec.json> --profile <profile.json> [--runs .assetgrove/runs] [--json]
```

Makes the profile's detail-level chain (`model3d.lods`) and a rendition per quality tier (`model3d.tiers`). Each level keeps the skeleton, skin weights, clips and UVs, and is left out with a reason when it fails its check. Stages a one-candidate run. Spends nothing. Exits 5 when the chain fails QA.

MCP tool: `lod`, arguments `run`, `candidate`, `model`, `provenance`, `spec`, `profile`, `runs`.

### `look-dev`

```text
look-dev --model <model.glb> --provenance <provenance.json> --spec <spec.json> --bible <BIBLE.md> --profile <profile.json> [--cap <usd>] [--runs .assetgrove/runs] [--work-item <label>] [--provider-script <module>] [--round 1] [--dry-run] [--json]
```

Repaints a picked 3D character's base colour in the bible's look and gives the eyes a glossy material. It also writes fur groom maps and seasonal tints (`model3d.groom`). Stages a one-candidate run with before-and-after renders. The cap defaults to the profile's `model3d.lookdev.capUsd`, else $3. Exits 5 when a check fails. See [look-dev](https://github.com/clockgrove/assetgrove/blob/main/docs/look-dev.md).

MCP tool: `look_dev`, arguments `model`, `provenance`, `spec`, `bible`, `profile`, `cap`, `runs`, `workItem`, `round`.

## Identity and sets

### `identity-eval`

```text
identity-eval [--bible <BIBLE.md>] --cases <cases.json> [--profile <profile.json>] [--log <identity-eval.jsonl>] [--record] [--cap <usd>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Scores a local labelled image set against identity locks. Reports accuracy per threshold, the recommended threshold and agreement with the cases' QA verdicts. Writes one JSON line per case to `--log`. `--record` writes the recommended threshold to `identity-thresholds.json` beside `--bible`, which enforce mode requires; it needs `--bible`. Never filters or approves. Keep the set and the log local. See [identity-lock scoring](https://github.com/clockgrove/assetgrove/blob/main/docs/generation-knobs.md#identity-lock-scoring).

MCP tool: `identity_eval`, arguments `bible`, `cases`, `profile`, `log`, `record`, `cap`, `workItem`, `runs`, `round`.

### `identity-check`

```text
identity-check --bible <BIBLE.md> [--subject <name>]... [--cap <usd>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Asks whether each identity record's written features, proportions and palette agree with its own approved references, for every identity or each named subject. Exits 1 when a record disagrees or could not be checked. Enforce mode then ignores that record until a person fixes it.

MCP tool: `identity_check`, arguments `bible`, `subject`, `cap`, `workItem`, `runs`, `round`.

### `audit`

```text
audit <set address> [--checks style,identity,loudness] [--bible <BIBLE.md>] [--target <dir>] [--cap <usd>] [--runs .assetgrove/runs] [--work-item <label>] [--provider-script <module>] [--round 1] [--dry-run] [--json]
```

Scores a set, any `asset://` folder, and reports each score's spread. It informs a person and never rejects or approves.

- Images get `style` (one vision call each) and, for a locked subject, `identity`.
- With `routes.vision` on a gateway decision model, `style` is one Score decision each; `audit.json` records each score's `judge` and level `probabilities`. A model that takes fewer images than a call sends exits 2 `route_unavailable` first. `routes.vision` is shared: `card`'s descriptions, sheet grouping, the generation loop's vision verdict and planning's compiler fallback (no `routes.compiler`) also call it for written text, which a decision model does not write, so point it at a decision model only for audit runs.
- `sfx` members with a WAV, grouped by subject, get `loudness`: each within `audio.setSpreadLu` (default 2 LU) of the set's median. Free. Other audio kinds are not judged.
- `--bible` defaults to the project's `.assetgrove/art-direction/BIBLE.md`.
- Writes `audit.json` and `audit-sheet.png` into its run directory only.
- With the search package, `outliers` is the set's free embedding ranking.

MCP tool: `audit`, arguments `set`, `checks`, `bible`, `target`, `cap`, `workItem`, `runs`, `round`.

### `compare`

```text
compare <before> <candidate> [--region "<region>"]... [--frame <n>] [--view <n>] [--frame-width <px>] [--out .assetgrove/compare] [--json]
```

Writes `<out>/compare.png`: the version before, the candidate and a difference map, with region outlines and numbers only. Reports `identical`, `changed` and `outsideChange`, the share of the figure changed outside every region. With regions, above 0.05 it adds the advisory reason `changed_outside_region`. `--frame` names a strip's frame and `--view` a 3D asset's turntable view. Regions take `request-change`'s form; a malformed one exits 2. Free.

MCP tool: `compare`, arguments `before`, `candidate`, `region`, `frame`, `view`, `frameWidth`, `out`.

## Picking and review

### `pick`

```text
pick --run <run directory> --target <target directory> [--candidate <id>] [--profile <profile.json>] [--duplicate <existing-version|keep-separate|exit>] [--existing-version <assetId>@<version>] [--labels <labels.json>] [--json]
pick --run <turnaround run> [--candidate <id>] [--json]
```

Writes the chosen candidate and its manifest into the target, review pending, then runs the target's validator. Only a person runs it, unless `pick` is delegated. Calls no model and spends nothing.

- **Confirmation.** Headless settings and a `pick` delegation must name `--candidate` (exit 2 without one). Otherwise a record, an MCP form or the TTY answers, or it exits 8.
- **Validator.** It runs only with an approval of its command hash (`commands.approved` or `<configDir>/approvals/<hash>.json`), else pick asks or exits 8 before writing. A rejection exits 6.
- **Licence.** An output the target's licence or a third-party origin's terms do not allow exits 7 before writing.
- **Duplicates.** A candidate whose bytes match a tracked version exits 2 with `outcome` `decision-required` and `duplicates`. `--duplicate existing-version` (with `--existing-version`) returns that reference, `keep-separate` admits it separately, `exit` writes nothing. The first two need a person.
- **Labels.** `--labels` confirms a generated tile sheet's labels (`c<n>-<kind>/labels.json`, maybe corrected). Only a person confirms them.
- **Profile.** When the target's current profile differs from the stage-time one only in hand-off fields, pick uses it; any other difference exits 2 `plan_changed`.
- **Turnaround.** A turnaround run needs no `--target`. Pick writes its views and the subject's identity lock into the bible. Only a person confirms it.

See [library](https://github.com/clockgrove/assetgrove/blob/main/docs/library.md).

MCP tool: `pick`, arguments `run`, `candidate`, `target`, `profile`, `duplicate`, `existingVersion`, `labels`.

### `pick --batch`

```text
pick --batch <file.json> [--json]
```

Picks one candidate of each of several runs with one confirmation. The file is a JSON list of `{run, candidate?, target?, profile?}`, each under pick's rules. The form lists each entry's subject, run, candidate and whether it approves an identity lock; changed bytes or a changed list exit 2 `plan_changed`. Headless settings answer only where they would answer each pick alone. A failing entry is named in `entry`; `entries` lists each outcome in order. See [Batch picks](../SKILL.md#batch-picks).

MCP tool: `pick_batch`, arguments `entries`.

### `intake`

```text
intake <file> --target <target directory> [--profile <profile>] [--json]
```

Hashes a file's bytes and lists every exact match in the target's library under `matches`, historical versions included. `outcome` is `distinct`, or `decision-required` with the outcomes `existing-version`, `keep-separate` and `exit` that pick chooses for a staged candidate. Same name or look with different bytes is distinct. An unfetched Git LFS pointer exits 2. Read-only and free.

MCP tool: `intake`, arguments `file`, `target`, `profile`.

### `review`

```text
review <address> [--candidate <id>] [--version <n|sha256>] [--comment <text>] [--reply <id>] [--resolve <id>] [--reject <reason>] [--placeholder] [--frames <from-to>] [--cell <column,row>] [--time <start,end>] [--json]
```

Appends one annotation to a review record. The address is an asset's card, media or review record, or a run directory with `--candidate`. `--version` defaults to the current one.

| Option          | Does                                                                              |
| --------------- | --------------------------------------------------------------------------------- |
| `--comment`     | Comments. Anchor it with `--frames`, `--cell` or `--time`, checked against the version. |
| `--reply`       | Replies, with `--comment`, to the annotation it names.                           |
| `--resolve`     | Closes a request; `--comment` is its note.                                        |
| `--reject`      | Rejects with a reason.                                                            |
| `--placeholder` | Marks that exact version as a placeholder, which a release `deliver` refuses.     |

Give at most one of `--reply`, `--resolve` and `--reject`. No confirmation, no spend. An agent comments only when the person asks, and never rejects or marks a placeholder on its own.

MCP tool: `review`, arguments `address`, `candidate`, `version`, `comment`, `reply`, `resolve`, `reject`, `placeholder`, `frames`, `cell`, `time`.

### `approve`

```text
approve <address> [--version <n|sha256>] [--json]
```

The only way to approve a version. A person confirms it as a pick; headless settings exit 8 and write nothing. The digest covers the review record's head, so a new annotation makes it ask again. Sets the card's state to approved; the manifest's review stays pending. Only a person runs it.

MCP tool: `approve`, arguments `address`, `version`.

### `library adopt`

```text
library adopt (<address> | --asset <id>) --original <file> [--target <dir>] [--profile <profile.json>] [--bible <BIBLE.md>] [--json]
```

Hands off a person's edit of a picked asset's file as its next version. `--original` is the version the card locks (its sha256 must equal `lock.sha256`).

- Runs the free QA checks on the edit (exit 5 on failure). An audio edit must be a WAV; `notRun` names the recipe checks it skips.
- A person confirms it as a pick; headless settings exit 8. Only a person runs it.
- Renders the hand-off again from the asset's run, signs the file with C2PA credentials naming the original, and runs the validator under pick's rules. A failure (exit 6) records no version and puts back every file.
- A file equal to the current or an older version exits 2 `version_exists`.

MCP tool: `library_adopt`, arguments `address`, `asset`, `original`, `target`, `profile`, `bible`.

### `card edit`

```text
card edit <address> [--title <text>] [--description <text>] [--tag <tag>]... [--label <label>]... [--body <markdown>] [--field <name=value>]... [--json]
```

Changes a card's person fields. `--tag` or `--label` (repeatable) replaces the tags, resolving vocabulary aliases. `--body` replaces the Markdown after the front matter. `--field` sets a field Assetgrove does not own; a machine field exits 2 `card_field_owned`. No confirmation, no spend. An agent runs it only for an edit the person asked for.

MCP tool: `card_edit`, arguments `address`, `title`, `description`, `tag`, `label`, `body`, `field`.

### `card describe`

```text
card describe [<address>] [--propose] [--missing] [--target <dir>] [--profile <profile.json>] [--cap <usd>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Has a vision model write a card's `description` and `tags`, for one asset or, with `--missing`, every card without a description. Text a person wrote is never overwritten; such cards are listed under `skipped`. `--propose` writes a proposal file in the run directory instead and returns its path, for `card accept`. Labels are proposed only from the project vocabulary.

MCP tool: `card_describe`, arguments `address`, `propose`, `missing`, `target`, `profile`, `cap`, `workItem`, `runs`, `round`.

### `card accept`

```text
card accept <proposal> --field <description|labels>... [--json]
```

Applies the named fields of a proposal `card describe` wrote in proposal mode. A person confirms it as a pick; headless settings do not accept. A stale source, an edit to a selected field since the proposal, or a label outside the vocabulary refuses the write. Free. Only a person runs it.

MCP tool: `card_accept`, arguments `proposal`, `field`.

## Library

### `library check`

```text
library check [--target <dir>] [--profile <profile.json>] [--json]
```

Checks the library under the profile's `library.root`. Every pick needs a card and a review record, each card's machine fields must match the records, and media must be in Git LFS. A file that differs only in layout is listed under `needsRebuild`. Exits 6 `library_check_failed` with `error.problems` `[{file, code}]`. With `animation.facings`, a missing facing is `facing_missing`. Read-only. See [library](https://github.com/clockgrove/assetgrove/blob/main/docs/library.md).

MCP tool: `library_check`, arguments `target`, `profile`.

### `library rebuild`

```text
library rebuild [--target <dir>] [--profile <profile.json>] [--json]
```

Rewrites every card's machine fields, every `index.md` and `log.md`, the credits report and the review records' layout from the records. A second run changes nothing. Problems the records cannot fix still exit 6.

MCP tool: `library_rebuild`, arguments `target`, `profile`.

### `library labels`

```text
library labels [--target <dir>] [--dry-run] [--apply] [--json]
```

Previews label mappings, collisions, unknown labels and affected cards from `.assetgrove/labels.json`; the default is a dry run. `--apply` normalizes known labels and keeps unknown ones. Collisions refuse every write.

MCP tool: `library_labels`, arguments `target`, `apply`.

### `library stats`

```text
library stats [--target <dir>] [--profile <profile.json>] [--json]
```

Counts assets by `kind` and `state`, and reports the share of change requests approved within the next two versions. Read-only.

MCP tool: `library_stats`, arguments `target`, `profile`.

### `library worklist`

```text
library worklist [--target <dir>] [--profile <profile.json>] [--open] [--json]
```

Lists every review note with its `state` (`open` or `resolved`), anchor, source version and resolution. `--open` keeps open notes only. Note text is returned only under `sharedText`. Read-only.

MCP tool: `library_worklist`, arguments `target`, `profile`, `open`.

### `library relations`

```text
library relations [--target <dir>] [--profile <profile.json>] [--asset <id>] [--sha256 <hash>] [--json]
```

Lists recorded `derived-from`, `variant-of` and `part-of` links in both directions. `--asset` selects an asset and `--sha256` one of its versions. Reports changed sources and the downstream versions that depend on them. Read-only.

MCP tool: `library_relations`, arguments `target`, `profile`, `asset`, `sha256`.

### `library diff`

```text
library diff [--target <dir>] --base <ref> --head <ref> [--json]
```

Compares committed asset versions, labels, reviews and tracked renditions between two Git refs, as Markdown for a pull request or as JSON. No checkout or fetch. Read-only.

MCP tool: `library_diff`, arguments `target`, `base`, `head`.

### `library drift`

```text
library drift [--target <dir>] [--profile <profile.json>] [--bible <bible>] [--json]
```

Lists `otherVersion`: assets made under another bible version, each with its cached `judgement`. Also `stale`, those judged to need redoing, and `modified`, whose file differs from the card's `lock.sha256`. No model call. Read-only.

MCP tool: `library_drift`, arguments `target`, `profile`, `bible`.

### `library judge-stale`

```text
library judge-stale [--target <dir>] [--profile <profile.json>] [--bible <bible>] [--asset <id>]... [--cap <usd>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

For each asset made under another bible version and not yet judged (or each `--asset`), makes one `bible-staleness` decision: should it be redone? Answers are cached in `<stateDir>/staleness/`, where `library drift` reads them. An asset with no local thumbnail stays unjudged (`noThumbnail`). A bible with no version exits 2. A finished request runs again, its journal answering every call it holds, so a lost cache refills for free.

MCP tool: `library_judge_stale`, arguments `target`, `profile`, `bible`, `asset`, `cap`, `workItem`, `runs`, `round`.

### `ls`

```text
ls <address> [--target <dir>] [--json]
```

Lists a folder of the `asset://<game>/` tree: the root, `by-kind/<kind>/`, `by-subject/<subject>/`, `by-tag/<tag>/`, `stale/`, `runs/`, `runs/<run>/`, `<asset>/` or `<asset>/versions/`. Returns `{address, kind: "folder", children, next?}`, at most 200 children per read. `--target` defaults to the Git top level. A file or unknown address exits 2.

MCP tool: `ls`, arguments `address`, `target` (default: the server's project).

### `cat`

```text
cat <address> [--target <dir>] [--out <file>] [--json]
```

Reads any address of the tree and returns `{address, contents}`, as `resources/read` does. `<asset>/card` and `log` are Markdown, `provenance` and `review` JSON, `image` a thumbnail of at most 512 px, `image/full` the file. Content over 64 KB is replaced by a pointer with `tooLarge: true`. `--out` (CLI only) writes the file the address names. Read-only over MCP.

MCP tool: `cat`, arguments `address`, `target` (default: the server's project).

## Storage

See [docs/storage.md](https://github.com/clockgrove/assetgrove/blob/main/docs/storage.md).

### `storage set`

```text
storage set <asset> --level <level> [--target <target directory>] [--profile <profile.json>] [--json]
```

Sets a picked asset's storage level: `public`, `private` or `local`. A looser level than the card's exits 2 `storage_level_looser`. A restricted level lists the media in the card's `storage.files` and adds it to the managed block of `<target>/.gitignore`. Media Git already tracks is listed under `tracked`.

MCP tool: `storage_set`, arguments `asset`, `level`, `target`, `profile`.

### `storage push`

```text
storage push [--target <target directory>] [--profile <profile.json>] [--json]
```

Copies each private asset's media to the store `storage.store` names, as `sha256/<hex>`, after checking it against the card. Local assets are never copied. No store exits 2 `storage_unset`. A missing file exits 6 `storage_missing` and differing bytes 6 `storage_checksum`.

MCP tool: `storage_push`, arguments `target`, `profile`.

### `storage fetch`

```text
storage fetch [--target <target directory>] [--profile <profile.json>] [--json]
```

Writes each private asset's media that is missing or differs here, from the store, after checking the store's copy (exit 6 otherwise, writing nothing). Local assets are listed under `local`. Run it before a build that needs the media.

MCP tool: `storage_fetch`, arguments `target`, `profile`.

## Transform and deliver

### `op`

```text
op <operation> <input...> --out <path> [--params <json object>] [--profile <profile.json>] [--digital-source-type <IPTC code or URI>] [--json]
```

Runs one media operation (`ops` lists them) over images or WAV files. Writes the outputs and a provenance record to `--out`: a file for one output, else a directory. Local. See [transform](https://github.com/clockgrove/assetgrove/blob/main/docs/transform.md).

MCP tool: `op`, arguments `operation`, `inputs`, `out`, `params`, `profile`, `digitalSourceType`.

### `recipe`

```text
recipe <recipe.json> <input...> --out <path> [--profile <profile.json>] [--digital-source-type <IPTC code or URI>] [--json]
```

Runs a recipe file's operations in order, deterministically, and writes the outputs and a provenance record to `--out`. Local.

MCP tool: `recipe`, arguments `recipe`, `inputs`, `out`, `profile`, `digitalSourceType`.

### `ops`

```text
ops [--json]
```

Lists every operation with its summary, parameters and engines. Local.

MCP tool: `ops`, no arguments.

### `rendition`

```text
rendition --recipes <directory> --recipe <name> --source <image> --source-sha256 <64-hex-sha256> --out <directory> [--source-provenance <record.json>] [--profile <profile.json>] [--digital-source-type <IPTC code or URI>] [--preview] [--json]
```

Builds `<recipes>/<name>.json` from the exact source bytes `--source-sha256` names, into `<out>/<digest>/`. `--preview` shows the paths and hashes without writing. An undeclared source needs `--digital-source-type`. Local; never approves or adds a version.

MCP tool: `rendition`, arguments `recipes`, `recipe`, `source`, `sourceSha256`, `out`, `sourceProvenance`, `profile`, `digitalSourceType`, `preview`.

### `deliver`

```text
deliver --selection <delivery.json> --out <directory> [--profile <profile.json>] [--preview] [--draft] [--json]
```

Delivers exact library versions through project recipes, with a `delivery.json` manifest, all or nothing. A missing item or a collision exits 2 before any write.

A release delivery (no `--preview`, no `--draft`) is the release gate. It refuses a placeholder version (`placeholder_selected`) and a third-party asset whose terms do not allow commercial use, modification and redistribution (`origin_terms`). When the profile's `release` policy asks, it also refuses an unapproved version (`version_unapproved`) or a licence outside its window (`license_window`). `--preview` and `--draft` report the same findings without refusing. See [the release gate](https://github.com/clockgrove/assetgrove/blob/main/docs/transform.md#the-release-gate).

MCP tool: `deliver`, arguments `selection`, `out`, `profile`, `preview`, `draft`.

### `atlas check`

```text
atlas check [--target <dir>] [--profile <profile.json>] [--json]
```

Re-reads every `atlas-pack` atlas the profile lists. Each page must match its recorded sha256, and each KTX2 page must decode within its error. Every picked sprite must be in the index with matching pixels. Exits 6 `handoff_check_failed` naming each page or frame; a profile without `atlas-pack` exits 2. Offline, so a game's CI can run it.

MCP tool: `atlas_check`, arguments `target`, `profile`.

### `disclosure`

```text
disclosure [<root>] [--selected <media-path>]... [--out <file>] [--json]
```

Reads the cards under `<root>` (default the current directory) and their provenance. Reports assets by kind and source type, models, providers and provider terms, then text for Steam's AI content survey and itch.io's AI tags. Reads no prompt text. Repeat `--selected` with paths relative to the library root to report on a release's files only. `--out` writes the summary as Markdown inside the current directory. It makes no claim of legal compliance. See [disclosure](https://github.com/clockgrove/assetgrove/blob/main/docs/disclosure.md).

MCP tool: `disclosure`, arguments `root`, `out`, `selected` (array of media paths).

## Spend and runs

### `estimate`

```text
estimate <command> [--args <json>] [--work-item <label>] [--provider-script <module>] [--json]
```

Runs a paid command's plan step and returns what its dry run prints with `--json`, under that command's name. `--args` holds the command's tool arguments. The digest is the sha256 of the request, so the same request gives the same digest. Exits 3 when the forecast is over a cap. A free or unknown command, or a call that spends nothing under these settings, exits 2.

MCP tool: `estimate`, arguments `command`, `args`, `workItem`.

### `confirm`

```text
confirm <hex> [--json]
```

Confirms a pending spend, pick, write, policy, command or settings request at a terminal.

- Spend, pick, write and policy requests write `<configDir>/confirmations/<hex>.json`. A pick with no candidate asks which one.
- A policy request is a borderline prompt-policy answer, which only a person clears.
- A command a file names (a validator, a material command, a provider script) writes `<configDir>/approvals/<hex>.json`. Headless settings ignore these: list the hash in `commands.approved` instead.
- A settings request writes its fields into the settings file.

What it shows is rebuilt from what the id hashes. Without a TTY, a pending request, or a request that still makes that id, it exits 2. A decline exits 8 `confirmation_declined`. CLI only.

### `spend`

```text
spend <status|check> [--provider <id>] [--work-item <label>] [--provider-script <module>] [--json]
```

- `status`: the ledger (`<stateDir>/spend.jsonl`), the caps, the last 24 hours' spend and the work item's spend. It also lists each spend hold, whether it is acknowledged, and `expiredLookups`.
- `check`: per provider (`--provider` narrows it), whether a limit is declared and whether the provider's balance verifies it. Only a `prepaid` limit with `usd` can be verified; a balance above it exits 3 `provider_limit_mismatch`. `--provider-script` names the scripted provider's module.

Spends and writes nothing.

MCP tool: `spend`, arguments `action`, `provider`, `workItem`. The provider script flag is CLI-only.

### `spend reconcile`

```text
spend reconcile [--provider-script <module>] [--json]
```

Retries each pending lookup in `<stateDir>/reconcile.jsonl`: a run whose per-call costs the provider had not reported when it ended. A gap between the ledger and the provider above the settings' margin appends a spend hold. Every paid command then exits 3 `spend_hold` until the hold's id is in `spend.acknowledgedHolds`. A lookup unanswered past `reconcile.pendingMaxAgeHours` is resolved as failed. A paid run also retries lookups at its start. Spends nothing. See [docs/settings.md](https://github.com/clockgrove/assetgrove/blob/main/docs/settings.md#reconcile).

MCP tool: `spend_reconcile`, no arguments. The provider script flag is CLI-only.

### `runs list`

```text
runs list [--runs <dir>] [--json]
```

Lists every run directory under `--runs` (default `.assetgrove/runs`) with its command, digest, `status` (`running`, `finished`, `failed` or `interrupted`), times, attempts, call count, forecast and cap. Read-only.

MCP tool: `runs_list`, argument `runs`.

### `runs show`

```text
runs show <r-16hex> [--runs <dir>] [--json]
```

Shows one run: its `request`, `state`, `record` and each journaled call's operation, provider, model and cost. An unknown id exits 2. Read-only.

MCP tool: `runs_show`, arguments `run`, `runs`.

## Server

### `mcp`

```text
mcp [--read-only] [--target <dir>] [--work-item <label>] [--provider-script <module>]
```

Serves one MCP tool per command other than `mcp` over stdio. Each tool returns its command's JSON document as `structuredContent`, with `isError` when not ok. File paths are local to the server.

- A paid call with a `progressToken` gets `notifications/progress` at least once per job. A run goes on if the client drops; repeating the request resumes it.
- It serves the library of `--target` (default the Git top level) as `asset://<game>/` resources, with subscriptions.
- `--read-only` serves only tools that never write, pick or spend.
- A TLS or proxy variable the settings' `environment.allow` does not list exits 2 `settings_invalid`.

Stdout carries the protocol; logs go to stderr.

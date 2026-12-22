# Assetgrove commands

Every command takes `--help` (its rules); all but `mcp` take `--json`.

## How paid commands run

A paid command (one `estimate` takes) runs in two steps:

- **Plan step.** `--dry-run` prints the request's WorkPlan: `jobs`, `candidates`, `forecastUsd`, `capUsd`, `capSource`, `paid`, `inputs` hashes, `options`, `digest` and `runDir`. It spends and writes nothing, ledger included; its only provider call is an ElevenLabs account read.
- **Real run.** A person confirms the spend (several at once: `spend batch`): headless settings, a `<configDir>/confirmations/<hex>.json` record, an MCP form or the TTY prompt. Else it exits 8 `confirmation_required` (`error.confirmation`, `assetgrove confirm <hex>`).
- The run lives in `r-<first 16 digest hex>` under `--runs` (`--out` for `apply`): `request.json`, a `lock`, `calls/<callKey>.json` per call, `state.json` and `run.json`. A held lock exits 2 `run_in_progress`.
- A run's result carries `credits: [{provider, credits, usd, estimated, uncounted?}]` for a provider that meters in credits, one entry per basis: `usd` is priced at `usdPerCredit`, or an estimate from list prices when `estimated`.
- A repeated finished request returns its run (`reused: true`), calling no provider; an interrupted one pays only for calls its journal lacks. `--round` (default 1) is in the digest: a new round is a new run.
- Caps: see [Environment](../SKILL.md#environment).
- A request with prompt text first calls the prompt policy's model check, failing closed: exit 4 if its call fails, exit 2 `route_unavailable` if no route serves decisions.

[Commands](../SKILL.md#commands) lists commands that write into the target. A [delegation](../SKILL.md#delegation) may answer a confirmation within its scopes.

## Image regions

`--photo`, `--source` (image kinds), `--sheet`, `--first-frame`, `--last-frame`, `--key-pose` and their MCP arguments take `<file>#xywh=<x>,<y>,<w>,<h>` (pixels or `percent:…`), `<file>#mask=<m.png>` or `<file>#xywh=…&mask=<m.png>`. Only the box counts; pixels outside the mask (a PNG the image's or box's size, alpha or grey ≥ 128 inside, path from the cwd) turn transparent. Records name region and mask (path, sha256); bad ones exit 2 `invalid_input`. An exact filename is read whole; `#use=local` is never sent ([local images](https://github.com/clockgrove/assetgrove/blob/main/docs/local-images.md)).

## Setup

### `init`

```text
init --directory <target> [--profile-preset <id>] [--style-preset <id>] [--world <name>] [--look <file.json>] [--real-subjects] [--lfs-hooks] [--harness <id>] [--providers <adapterId,...>] [--overwrite] [--git-only] [--preview] [--json]
```

For `lfs_required`, run `init --directory <target> --git-only`. This adds only missing lines to the project's `.gitignore` and the current profile's library `.gitattributes`. Preview with `--preview`.

Non-interactive, no model. `--world` defaults to the folder name. Writes:

- `.assetgrove/profile.json` from `sprite-32` (default; pixel, 32x32), `sprite-64` (smooth, 64x64), `painted` (stills, `fullFrame` scenes; no frame size) or `model-3d` (`character-3d`, `prop-3d`; `model3d` budgets, no `animationFamily`).
- `.assetgrove/art-direction/BIBLE.md` and its presets from `cozy-storybook` (default), `flat-cartoon-kids` or `dark-gritty-isometric`; `--real-subjects` sets `axes.realism` for real subjects (returns `realism`); `--look <file.json>` keys win (returns `fromLook`, `fromPreset`); refusals name `field`.
- The prompt template, `art-direction` and (this version's) `assetgrove` skills, `.gitignore` rules and `<library.root>/.gitattributes` (Git LFS, `text eol=lf`, union-merge).

Idempotent. Exit 2, writing nothing: `invalid_input` (`conflicts`: differing files) without `--overwrite`, `key_tracked`, `git_required` outside Git. Writes only `files` and, with `--lfs-hooks`, the repository's own Git LFS hooks; never commits. `--preview` writes nothing: `files` statuses become `would-*`, `unchanged` or `conflict` (would refuse); `apply` is the real call.

Returns:

- `defaults`: options init filled; `harness` `{id, source}` (`CLAUDE_CODE_REMOTE=true`: `claude-code-cloud`); `steps` (`{id, status, detail}`): guard, files, accounts, Git LFS, its key recipe, `paid-runs`, `settings` (`settings_change`, limit `provider` from `providerIds`; the person adds `suggestedRoles`, `suggestedRoutes`), `spend-check`, notices.
- `bibleQuestions`; `audioQuestions` for `audio.loudness` (no default); `providers`: each provider's `signUpUrl`, `keyUrl`, `limitKinds`, `keySeen`, routes and `receives` (by `sentKinds`); `adapters` of listed packs (ids `--providers` accepts), `packSettings` (never written), `files`, `delegation`.

MCP tool: `init`, arguments `directory`, `profilePreset`, `stylePreset`, `world`, `look`, `realSubjects`, `lfsHooks`, `harness`, `providers`, `overwrite`, `gitOnly`, `preview`.

### `bible`

```text
bible describe --bible <BIBLE.md> [--json]
bible preset --bible <BIBLE.md> --preset <preset> [--preview] [--json]
bible preview --look <file.json> --style-preset <id> [--world <name>] [--real-subjects] [--json]
bible swatch --bible <BIBLE.md> --out <file.png>
bible anchor add --bible <BIBLE.md> --image <file>[#xywh=…] --role positive|negative [--subject] [--look] [--view] [--license] [--preview]
bible anchor remove --bible <BIBLE.md> --path <path> [--preview]
bible subject --bible <BIBLE.md> --subject <id> --description <text> [--preview]
bible moods --bible <BIBLE.md> --mood <mood>... [--preview]
bible content-limits --bible <BIBLE.md> --limit <limit>... [--preview]
```

`describe`, `preview` and `swatch` ask no one. `describe` validates and prints a bible; `warnings` name non-`accent` colours outside `valueRange` or `saturation`. `preset` rewrites look and tone from a style preset, keeping palette, anchors, locks. `preview` prints `init --look`'s BIBLE.md without writing; `--json` adds `fromLook`, `fromPreset`, `realism`. `swatch` writes the palette swatch `stage` sends, and a phone-sized `<out stem>.preview.png` listed in `previews`. `anchor add` copies the image (or region) beside the bible, lists it, returns `source`, `region` (`{x,y,w,h}`/null), `width`, `height`, `mediaType`, `bytes`, `sha256`, `undo` (`command`, `mcp`) and `anchors`. `anchor remove` unlists one (file kept), returning `path`, `role`, `fileKept`, `anchors`. Actions `anchor-add`, `anchor-remove`; neither bumps `version`. Refusals list `allowed`. Local. See [BIBLE.md](https://github.com/clockgrove/assetgrove/blob/main/skills/art-direction/references/bible-format.md).

MCP tool: `bible`, arguments `action`, `bible`, `preset`, `look`, `stylePreset`, `world`, `realSubjects`, `out`, `image`, `role`, `subject`, `view`, `license`, `path`, `description`, `mood` and `limit` (string arrays), `preview`.

### `bible` edits

`subject` sets a subject's description and puts it in its identity lock's `signatureFeatures` in place of the old description (else first; other features kept), bumping the lock's `version` to `<version>+features-<hash>`; `moods` sets `tone.moodRange` (dropped moods leave `adjustable.mood`), `content-limits` sets `tone.contentLimits`. `preset`, `anchor add|remove`, `subject`, `moods` and `content-limits` return `changes` and `diff`, edit only their lines (comments and formatting keep their bytes) and write only after a person confirms: exit 8 `confirmation_required` until an MCP form, the terminal or `assetgrove confirm <id>`; headless settings and delegations do not answer. `anchor add` copies its image only after the yes. `--preview` returns the change, writes nothing and asks no one.

### `settings`

```text
settings <path|show|check> [--json]
```

Changes nothing.

- `path`: the settings file, whether it exists, and the config and state directories. If `ASSETGROVE_CONFIG` names a missing file, this command, `doctor` and `status` report `missingConfig` with `path`, `exists`, `format` and `fix`. `doctor` reports `not_ready` (exit 2). Spending remains blocked.
- `show`: the settings with every default filled; per provider, the key variable's name and whether it is set, never a key.
- `check`: per provider, key present, limit declared and verified, `settle` (`reported` or `declared`) and `reconcile` (`lookup` or `unavailable`). A reading in credits gives `balance` and `unit`; without `usdPerCredit` it is not counted as USD and verifies no limit. A refused environment variable is listed; no provider is read.

MCP tool: `settings`, argument `action`.

### `settings change`

```text
settings change [--run-usd <usd>] [--daily-usd <usd>] [--work-item-usd <usd>] [--limit <provider=id,kind=kind,...>...] [--rate <provider=id[,usdPerCredit=usd]>...] [--allow-environment <variable>...] [--acknowledge-holds <hold>...] [--acknowledge-blobs <blob>...] [--ffmpeg <path>] [--extension <package>...] [--store <name>=<json>...] [--use-store <name>] [--runs-archive <automatic|explicit>] [--json]
```

Proposes a change only a person's confirmation writes (all or none): caps, providers' `limit`s, `environment.allow`, `audio.ffmpeg`, `spend.acknowledgedHolds`, `keyGuard.acknowledgedBlobs` and `extensions` packages.

- `--rate`: `provider=<id>[,usdPerCredit=<usd>]` (tool: `rates`) writes `providers.<id>.usdPerCredit`; blank: `notWritten`, spend stays in credits.
- `--extension`: shows each package's version; listed ones are `unchanged`.
- `--store`: `<name>=<json definition>` (tool: `stores`, entries `{name, uri, access?, auth}`) writes `storage.stores.<name>`; `--use-store <name>` (tool: `useStore`) writes `storage.store` as `{ "use": "<name>" }`. A definition without a fitting `auth` exits 2 before asking.
- `--runs-archive` (tool: `runsArchive`) sets `storage.runs.archive`. Only a person confirming `settings change` can enable `automatic` for a writable store selected by `storage.runs.use`. Uploads include private prompts and rejected candidates as runs progress. With `explicit` (the default), only `runs push` uploads a run.
- `--limit` per provider: `provider=<id>,kind=<kind>[,usd=<usd>][,period=<period>][,acceptUnlimited=true]` (tool: `limits`, entries with those keys). `kind` is `key-budget`, `team-budget`, `project-hard-limit`, `workspace-limit`, `prepaid` or `unlimited`. `unlimited` without `acceptUnlimited` goes under `notWritten`.
- An MCP form writes what the person submits; otherwise it exits 8, saving the request for `assetgrove confirm <hex>`: `error.confirmation` has `fields` (paths) and `request` (lines shown). Headless, it exits 8 and writes nothing.
- An unknown provider, hold id, variable or package (unresolved, or of an `api` core does not load) exits 2 before asking.
- A write changes only those fields, each with a `confirmedBy` entry. Returns `{id, method, path, written, notWritten, unchanged}`.

MCP tool: `settings_change` (marked as requiring the person), arguments `runUsd`, `dailyUsd`, `workItemUsd`, `limits`, `rates`, `allowEnvironment`, `acknowledgeHolds`, `acknowledgeBlobs`, `ffmpeg`, `extensions`, `stores`, `runsArchive`, `useStore`.

### `extensions`

```text
extensions [--json]
```

Lists core, then each loaded extension: `{name, package, version, entry, kinds, presets, adapters}`, `downloads` (`{path, bytes}`). A listed package missing, declaring another `api` or with a Git-tracked entry fails every command (exit 2). See [docs/extensions.md](https://github.com/clockgrove/assetgrove/blob/main/docs/extensions.md). Local.

MCP tool: `extensions`, no arguments.

### `extensions setup`

```text
extensions setup <name> [--json]
```

Runs loaded extension `<name>`'s setup: hash-pinned files land in `<stateDir>/models` (mismatch: exit 4); progress: stderr (`{event, file, downloaded, total}` with `--json`). Returns `setup: [{file, bytes, sha256, path, seconds}]`, `totalBytes`. Unknown names or no setup exit 2. Free.

MCP tool: `extensions_setup`, argument `name`.

### `extensions add`

```text
extensions add <name> [--run-usd] [--daily-usd] [--work-item-usd] [--limit...] [--rate...] [--allow-environment...] [--acknowledge-holds...] [--acknowledge-blobs...] [--ffmpeg] [--json]
```

Installs the newest `@clockgrove/assetgrove-<name>` core loads (lockfile's package manager), lists it by one `settings change` with these options, then runs setup. Exit 2 for unknown names or versions, 8 unaccepted (unlisted), 4 `install_failed`. Returns each step's outcome.

MCP tool: `extensions_add` (marked as requiring the person), arguments `name`, `runUsd`, `dailyUsd`, `workItemUsd`, `limits`, `rates`, `allowEnvironment`, `acknowledgeHolds`, `acknowledgeBlobs`, `ffmpeg`.

### `keys`

```text
keys [--harness <harness>] [--providers <adapterId,...>] [--config <file>] [--json]
```

CLI only, at a terminal (else exit 2): asks for each key `doctor` lists, hidden, and registers the server with them for `--harness` (`claude-code` default, `copilot-cli`, `codex`). Returns `config`, `keys`, `reconnect`; never a value.

### `doctor`

```text
doctor [--profile <profile.json>] [--target <target directory>] [--offline] [--remote] [--harness <harness>] [--providers <adapterId,...>] [--json]
```

Run before `init`. Returns `prerequisites` `{id, status, blocks, detail, fix}`: `status` `ok`, `missing` or `unsupported`; `blocks` `now` (for `init`), `push` (`git-lfs-hooks`: init's `lfsHooks`), `pack:<package>` or `provider:<id>`; `fix` `null` when ok. Ids: `git-repository`, `git-lfs`, `git-lfs-hooks`, `node`, `pack:<package>`, `provider-key:<id>`, `host:<host>` (a pack's download origin; `--offline` skips). An unloadable pack stops nothing.

Also `server` `{from, startedAt, version}` (`from: "cli"`: the shell's, not the server's), `harness` `{id, source}` and `keys` `{provider, keyEnv, keySeen, signUpUrl, keyUrl, fix}` (`--providers` adds unlisted adapters), never a key's value; `fix` names `key:<harness>.plugin-registered` and its reconnect.

`--profile` adds `findings` `{code, path, line?, problem, correction, presets}` and `errors` (failed preset doctors). Codes: `lfs-rules-outdated` (run `init` again), `provider-account` (plan refused or unreadable) and `restricted-media-tracked` (private or local media in public repositories). `--remote` (network; profile defaults to the target's) adds `storage-cold` (a store lacks the current version), `storage-denied` and `storage-remote-failed`; it conflicts with `--offline` (exit 2). Prerequisite `storage-cache` reports the cache's size against its limit.

`ready` `{now, blocking, fixes}`: `now` false if a `now` prerequisite fails, exiting 2 `not_ready`; `fixes` ordered. `later` `[{id, blocks, fix}]`: the others failing. No model call; read-only.

MCP tool: `doctor`, arguments `profile`, `target`, `offline`, `remote`, `harness`, `providers`.

## Generating

### `plan`

```text
plan --spec <spec.json> --bible <BIBLE.md> --profile <profile.json> --out <plan.json> [--brief <brief.json>] [--run-options <run-options.json>] [--template <template.md>] [--identity-mode <off|shadow|enforce>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Compiles a reviewable generation plan (`assetgrove-plan/1`) into `--out`. Never generates images.

- The compiler model writes the prompt and negatives in one call, recorded in the run's `compiler.json`. Without a provider, a marked template fallback is recorded.
- `--run-options` holds only `candidates`, `seed`, `strictness`, `exploration` and `capUsd` (exit 2 otherwise).
- The forecast covers the later `apply`'s calls too.

Show the person the plan's prompts, clamps and forecast.

MCP tool: `plan`, arguments `spec`, `bible`, `profile`, `out`, `brief`, `runOptions`, `template`, `identityMode`, `workItem`, `runs`, `round`.

### `apply`

```text
apply <plan.json> [--out <runs directory>] [--note <text>] [--work-item <label>] [--provider-script <module>] [--round 1] [--dry-run] [--json]
```

Generates exactly a saved plan, staged under `--out` (default `.assetgrove/runs`).

- A changed input exits 2; changed routes, estimates, output grants or cap exit 2 `plan_changed`.
- The prompt policy checks the plan's prompts before any spend (exit 9).
- The plan's spend confirmation covers one default-round `apply` with matching inputs and no higher forecast; any other asks again.
- Needs `VERCEL_AI_GATEWAY_API_KEY` or `--provider-script` (exit 4).

MCP tool: `apply`, arguments `plan`, `out`, `note`, `workItem`, `round`.

### `stage`

```text
stage --spec <spec.json> --bible <BIBLE.md> --profile <profile.json> [--candidates 4] [--note <text>] [--cap <usd>] [--runs .assetgrove/runs] [--work-item <label>] [--provider-script <module>] [--round 1] [--dry-run] [--json]
```

Generates candidates within the cap and stages those passing QA, with reasons and provenance. Image kinds call the gateway. 3D previews are `compare-views.png`, then each candidate's `compare-c<n>.png`, and each loop's `<loop>-frames.png`.

- Filtered candidates stay in the run (`run.json`'s `rejections`), listed under `filtered`, tinted in `contact.png`. None passing exits 5.
- A `sprite-strip` spec needs an approved `keyPose`.
- `fullFrame` (`still`, default with `composition`): opaque, uncut.
- `character-3d` makes rigged, animated `.glb` candidates through Tripo (`TRIPO_API_KEY`); `prop-3d`, static props sized by `heightM` or `bounds`. With no possible `front` reference, both exit 2 before spend, `--dry-run` included: run `turnaround`.
- Every `.glb` candidate, here and from `rig`, `lod` and `look-dev`, gets core's model checks. See [characters-3d](https://github.com/clockgrove/assetgrove/blob/main/docs/characters-3d.md#cores-model-checks).

MCP tool: `stage`, arguments `spec`, `bible`, `profile`, `candidates`, `note`, `cap`, `runs`, `workItem`, `round`.

### `edit-track`

```text
edit-track --track <master.wav> --bible <BIBLE.md> --profile <profile.json> [--extend <s>] [--intro <s>] [--regenerate <M:SS-M:SS>] [--remove-stem <stem>] [--add-stem <stem>] [--swap-stem <stem> --with <stem>] [--candidates 1] [--cap <usd>] [--runs .assetgrove/runs] [--work-item <label>] [--provider-script <module>] [--round 1] [--dry-run] [--json]
```

Stages one edit of a picked Lyria master as `stage` does; `pick` its candidates.

MCP tool: `edit_track`, arguments `track`, `bible`, `profile`, `extend`, `intro`, `regenerate`, `removeStem`, `addStem`, `swapStem`, `with`, `candidates`, `cap`, `runs`, `workItem`, `round`.

### `spec-edit`

```text
spec-edit --spec <spec.json> --field <path> (--value <json> | --remove) [--preview] [--json]
```

Sets or removes one dotted field of an asset spec (`fields.size`, `frames.width`; a digit indexes an array), keeping the file's indentation, line endings and other fields. `--value` is JSON text (`'"large"'`, `64`). Returns `changed`, `changes` (`path`, `before`, `after`), `diff` and `written`, validates the edited spec as its kind's spec before asking, so a person never confirms a spec `plan` or `stage` refuses, and is confirmed as `bible subject` is. Refusals name `field` (`spec`, `field`, `value`). Local.

MCP tool: `spec_edit`, arguments `spec`, `field`, `value`, `remove`, `preview`.

### `stage-source`

```text
stage-source --source <file> --spec <spec.json> --profile <profile.json> [--runs .assetgrove/runs] [--digital-source-type <IPTC code or URI>] [--origin <origin.json>] [--json]
```

Stages a file the developer has as candidate `c1`: no model call, key or spend. The spec's kind decides what the file is:

- A strip kind (`sprite-strip`): an Aseprite file. Stages the frames of the tag named `animationFamily` (every frame when untagged), layers composited.
- A single-frame kind (`still`): a PNG, JPEG, WebP or HEIC. Stages the pixels as drawn, or the [region](#image-regions)'s, as a PNG.
- An audio kind (`sfx`, `ambience`, `music`): a WAV, Ogg or M4A. Stages the kind's WAV master, which must pass its checks (exit 2). Ogg and M4A need FFmpeg (`audio.ffmpeg`, else `ffmpeg` on PATH).

An image's canvas must match the spec's `frames` size, else the profile's (exit 2). Declare `--digital-source-type` (`algorithmicMedia` or `digitalCreation`), or `pick` refuses it. `--origin` records an origin as `import` takes it.

MCP tool: `stage_source`, arguments `source`, `spec`, `profile`, `runs`, `digitalSourceType`, `origin`.

### `render-sprite`

```text
render-sprite --model <model.glb> --spec <spec.json> --profile <profile.json> [--runs .assetgrove/runs] [--digital-source-type <IPTC code or URI>] [--json]
```

Renders a `.glb` at the profile's `camera` as candidate `c1`: a `still` spec gives the rest pose, a `sprite-strip` spec the clip named its `animationFamily`. The profile's style applies; `fields.groundPoint` records the ground point. A camera-less profile, missing clip or oversized model exits 2; scale never changes. Source type: `--digital-source-type`, else the `.glb`'s, else undeclared. Spends nothing. See [rendered sprites](https://github.com/clockgrove/assetgrove/blob/main/docs/rendered-sprites.md).

MCP tool: `render_sprite`, arguments `model`, `spec`, `profile`, `runs`, `digitalSourceType`.

### `materials`

```text
materials --albedo <painted.png> --spec <spec.json> --profile <profile.json> --derivation <derivation.json> --out <directory> [--cap <usd>] [--work-item <label>] [--digital-source-type <IPTC code or URI>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Derives and checks the material channels `style.materials` requests from a painted albedo: writes renditions to `--out`, runs the target's compression and lit-preview commands (each hash-approved, exit 8) and judges them with vision QA. Rejected materials exit 5. See [materials](https://github.com/clockgrove/assetgrove/blob/main/docs/materials.md).

MCP tool: `materials`, arguments `albedo`, `spec`, `profile`, `derivation`, `out`, `cap`, `workItem`, `digitalSourceType`, `runs`, `round`.

### `turnaround`

```text
turnaround --subject <id> [--photo <file>...] [--video <file>...] --bible <BIBLE.md> --profile <profile.json> [--candidates 3] [--cap <usd>] [--max-halo <fraction>] [--check-photos] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Turns a subject's photos or walk-around video into turnaround candidates, one image call each: a four-view sheet (front, three-quarter, side, back; flat: no side) in the bible's look.

- `--video` (FFmpeg: `audio.ffmpeg`, else `ffmpeg` on PATH): each view's sharpest frame judged whole goes as a photo.
- `--check-photos`: no sheet; one `reference-view` decision per photo; returns `coverage`, `missing`, `spentUsd`. `--dry-run`: `plan.shots`, `plan.photoCheck`.
- Rejected: an empty cell, a figure on its cell's edge, a background edge (`--max-halo`), more than the subject (`turnaround:not-subject`).
- Writes each candidate's sheet, views, `turnaround.json` and `contact.png`. Exits 5 when none passes.
- Photos reach only the turnaround or check provider, as displayed, without metadata; records name label, sha256, never path.

See [turnaround](https://github.com/clockgrove/assetgrove/blob/main/docs/turnaround.md).

MCP tool: `turnaround`, arguments `subject`, `photo`, `video` (path arrays), `bible`, `profile`, `candidates`, `cap`, `maxHalo`, `checkPhotos`, `workItem`, `runs`, `round`.

### `vary`

```text
vary --run <run> --candidate <id> [--count 4] [--cap <usd>] [--runs .assetgrove/runs] [--work-item <label>] [--provider-script <module>] [--round 1] [--dry-run] [--json]
```

Makes variations of one still candidate: one reference-guided edit each, with fresh seeds. Writes `v<n>.<ext>`, `contact.png` and `compare.png` into its own run, reporting each `outsideChange`. Variations are not QA-filtered.

MCP tool: `vary`, arguments `run`, `candidate`, `count`, `cap`, `workItem`, `runs`, `round`.

### `request-change`

```text
request-change <address> --region "<x,y,w,h|mask=PATH|t=START,END> [frame N|view N] [ref PATH]... : <note>" [--region ...] [--keep-rest] [--candidates 2] [--bible <path>] [--cap <usd>] [--runs .assetgrove/runs] [--work-item <label>] [--provider-script <module>] [--round 1] [--dry-run] [--json]
```

Makes a new version's candidates from regions marked on the current one. A box is pixels, or percent when every value ends in `%`.

- Image, box or `mask=PATH`: a masked edit when the `edit` route's adapter declares `mask` (core's `openai` and `scripted` do); else a whole-image edit.
- Strip, every region names `frame N`: `fix-frame`'s path, one edit per frame.
- 3D (`.glb`), every region names `view N`: another round of the 3D kind with the note. Needs `--bible`.
- Audio, `t=START,END` in seconds: another round of the kind from its brief, with the notes.

Mixed region types or an overflowing region exit 2. Notes pass the prompt policy (exit 9). Each region becomes an `editing` annotation, so the version turns changes-requested. The working file must equal the current version: adopt a hand edit first.

MCP tool: `request_change`, arguments `address`, `region`, `keepRest`, `candidates`, `bible`, `cap`, `workItem`, `runs`, `round`.

## Sheets and animation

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

### `generate-sheet`

```text
generate-sheet --spec <spec.json> --bible <BIBLE.md> --profile <profile.json> [--technique <sheet|video>] [--first-frame <image>] [--last-frame <image>] [--cap <usd>] [--imports .assetgrove/imports] [--lock-bible <BIBLE.md>] [--identity-mode <off|shadow|enforce>] [--brief <brief.json>] [--note <text>] [--max-halo <fraction>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Has the model draw a whole animation cycle as one sheet, then imports it as `import` does. A sheet not slicing into `frames.count` figures exits 5 and is kept.

- `--brief` adds the author's brief. `--lock-bible`, `--identity-mode` and `--max-halo` work as for `import`.
- `--technique video` animates from the spec's `keyPose` (else `--first-frame`, else the identity lock) to `--last-frame`; the approved FFmpeg (`audio.ffmpeg`, else `ffmpeg` on PATH) decodes one loop of `frames.count` frames. An undecodable or short clip exits 5. See [the video route](https://github.com/clockgrove/assetgrove/blob/main/docs/sheet-import.md#the-video-route).

MCP tool: `generate_sheet`, arguments `spec`, `bible`, `profile`, `technique`, `firstFrame`, `lastFrame`, `brief`, `note`, `maxHalo`, `cap`, `imports`, `lockBible`, `identityMode`, `workItem`, `runs`, `round`.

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

### `write-families`

```text
write-families --import <import directory> --target <target directory> [--grouping <import>/grouping.json] [--jitter-bound 1] [--json]
```

Writes one strip and manifest per family of a `confirmed` grouping into the target, review pending, registered within the jitter bound in pixels. The status grants nothing: a person confirms these families' write and the grouping's digest.

- Runs the target's validator (exit 6) and pick's licence checks (exit 7).
- After a failed write of shared `atlas-pack` pages, `unwrittenInAtlas` names the families to write again.
- A family with no motion template is written undecided; `animation-qa --import` decides it.

Spends nothing; only a person runs it.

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

## 3D

### `rig`

```text
rig --model <model.glb> --provenance <provenance.json> --spec <spec.json> --profile <profile.json> [--runs .assetgrove/runs] [--json]
```

Re-rigs a 3D character on the target's shared skeleton (`model3d.rig`) and generates the clips its gait profiles and motions declare. Checks each clip and the model; stages one candidate to pick. Spends nothing; exits 5 when QA fails.

MCP tool: `rig`, arguments `model`, `provenance`, `spec`, `profile`, `runs`.

### `lod`

```text
lod --run <run dir> --candidate <id> [--profile <profile.json>] [--runs .assetgrove/runs] [--json]
lod --model <model.glb> --provenance <provenance.json> --spec <spec.json> --profile <profile.json> [--runs .assetgrove/runs] [--json]
```

Makes the profile's detail-level chain (`model3d.lods`) and a rendition per quality tier (`model3d.tiers`). Each level keeps the skeleton, skin weights, clips and UVs; one failing its check is left out with a reason. Stages one candidate. Spends nothing; exits 5 when QA fails.

MCP tool: `lod`, arguments `run`, `candidate`, `model`, `provenance`, `spec`, `profile`, `runs`.

### `look-dev`

```text
look-dev --model <model.glb> --provenance <provenance.json> --spec <spec.json> --bible <BIBLE.md> --profile <profile.json> [--cap <usd>] [--runs .assetgrove/runs] [--work-item <label>] [--provider-script <module>] [--round 1] [--dry-run] [--json]
```

Repaints a picked 3D character's base colour in the bible's look, glosses the eyes, writes fur groom maps and seasonal tints (`model3d.groom`), and stages one candidate with before-and-after renders, listed in `previews` (`compare-<view>.png`). Cap: the profile's `model3d.lookdev.capUsd`, else $3. Exits 5 on a failed check. See [look-dev](https://github.com/clockgrove/assetgrove/blob/main/docs/look-dev.md).

MCP tool: `look_dev`, arguments `model`, `provenance`, `spec`, `bible`, `profile`, `cap`, `runs`, `workItem`, `round`.

### `look sample`

```text
look sample --image <file>[#xywh=…][&mask=…] [--colours 12] [--white-point auto|none|<box>] [--segment auto|none] [--exclude <box>]... [--include <box>]... [--swatches <png>] [--json]
```

Measures the art's colours into `{look, colours, whitePoint, measured}`; `init` takes `look`. Segments first unless `#mask=` or `--segment none`. Free.

MCP tool: `look_sample`, arguments `image`, `colours`, `whitePoint`, `segment`, `exclude`, `include`, `swatches`.

### `look segment`

```text
look segment --image <file>[#xywh=…] [--exclude <x>,<y>,<w>,<h>]... [--include <x>,<y>,<w>,<h>]... --out <mask.png> [--preview <preview.png>] [--json]
```

Writes a `#mask=` mask of the art without edge-connected `background`, one-colour `frame` and `--exclude` boxes (`--include` keeps; exclude wins). Prints `{mask, source, parts}`; source-image options take `source`. `--preview` dims the rest. Free.

MCP tool: `look_segment`, arguments `image`, `exclude`, `include`, `out`, `preview`.

## Identity and sets

### `identity-eval`

```text
identity-eval [--bible <BIBLE.md>] --cases <cases.json> [--profile <profile.json>] [--log <identity-eval.jsonl>] [--record] [--cap <usd>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Scores a local labelled image set against identity locks (accuracy per threshold, recommended threshold, agreement with QA verdicts); logs cases to `--log`. `--record` (needs `--bible`) writes the recommended threshold, which enforce mode requires, to `identity-thresholds.json` beside it. Never filters or approves; keep both local. See [identity-lock scoring](https://github.com/clockgrove/assetgrove/blob/main/docs/generation-knobs.md#identity-lock-scoring).

MCP tool: `identity_eval`, arguments `bible`, `cases`, `profile`, `log`, `record`, `cap`, `workItem`, `runs`, `round`.

### `identity-check`

```text
identity-check --bible <BIBLE.md> [--subject <name>]... [--cap <usd>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Asks whether each identity record's features, proportions and palette agree with its approved references, for every identity or named subject. Exits 1 when a record disagrees or could not be checked; enforce mode then ignores it until a person fixes it.

MCP tool: `identity_check`, arguments `bible`, `subject`, `cap`, `workItem`, `runs`, `round`.

### `audit`

```text
audit <set address> [--checks style,identity,loudness] [--bible <BIBLE.md>] [--target <dir>] [--cap <usd>] [--runs .assetgrove/runs] [--work-item <label>] [--provider-script <module>] [--round 1] [--dry-run] [--json]
```

Scores a set, any `asset://` folder, and reports each score's spread. Informs only; never rejects or approves.

- Images get `style` (one vision call each) and, for a locked subject, `identity`.
- With `routes.vision` on a gateway decision model, `style` is one Score decision each; `audit.json` records each score's `judge` and level `probabilities`. Too few images allowed exits 2 `route_unavailable`. `card`, sheet grouping, the loop's vision verdict and planning's compiler fallback need text from `routes.vision`: set a decision model only for audits.
- `sfx` members with a WAV, grouped by subject, get `loudness`: each within `audio.setSpreadLu` (default 2 LU) of the set's median. Free. Other audio is not judged.
- `--bible` defaults to the project's `.assetgrove/art-direction/BIBLE.md`.
- Writes `audit.json` and `audit-sheet.png` only into its run directory.

MCP tool: `audit`, arguments `set`, `checks`, `bible`, `target`, `cap`, `workItem`, `runs`, `round`.

### `compare`

```text
compare <before> <candidate> [--region "<region>"]... [--frame <n>] [--view <n>] [--frame-width <px>] [--out .assetgrove/compare] [--json]
```

Writes `<out>/compare.png`: the version before, the candidate and a difference map. Reports `identical`, `changed` and `outsideChange` (the figure's share changed outside all regions); with regions, above 0.05 it adds the advisory reason `changed_outside_region`. `--frame` names a strip's frame, `--view` a 3D asset's turntable view. Regions take `request-change`'s form; a malformed one exits 2. Free.

MCP tool: `compare`, arguments `before`, `candidate`, `region`, `frame`, `view`, `frameWidth`, `out`.

## Picking and review

### `pick`

```text
pick --run <run directory> --target <target directory> [--candidate <id>] [--profile <profile.json>] [--duplicate <existing-version|keep-separate|exit>] [--existing-version <assetId>@<version>] [--labels <labels.json>] [--json]
pick --run <turnaround run> [--candidate <id>] [--json]
```

Writes the candidate and its manifest into the target, review pending, then runs the target's validator. An agent may call it. Only a person answers the prompt. For terminal confirmation, give them `error.confirmation.confirmCommand` to run from the same directory. Free.

- **Confirmation.** Headless settings and a `pick` delegation must name `--candidate` (exit 2 without one). Otherwise a record, an MCP form or the TTY answers, or it exits 8.
- **Final.** An MCP form's `final` (default on) also approves the written version: one form per keep. Off: not final, review stays pending, and `approve` approves it later. A turnaround pick and a `--duplicate existing-version` selection are never final.
- **Validator.** It needs its command hash approved (`commands.approved` or `<configDir>/approvals/<hash>.json`), else pick asks or exits 8 before writing. A rejection exits 6.
- **Licence.** An output the target's licence or a third-party origin's terms do not allow exits 7 before writing.
- **Duplicates.** A candidate whose bytes match a tracked version exits 2 with `outcome` `decision-required` and `duplicates`. `--duplicate existing-version` (with `--existing-version`) returns that reference, `keep-separate` admits it separately, `exit` writes nothing. The first two need a person.
- **Labels.** `--labels` confirms a generated tile sheet's labels (`c<n>-<kind>/labels.json`, maybe corrected); only a person does.
- **Profile.** When the target's profile differs from the stage-time one only in hand-off fields, pick uses it; any other difference exits 2 `plan_changed`.
- **Turnaround.** A turnaround run needs no `--target`; pick writes its views and the subject's identity lock into the bible, confirmed only by a person; never final.

See [library](https://github.com/clockgrove/assetgrove/blob/main/docs/library.md).

MCP tool: `pick`, arguments `run`, `candidate`, `target`, `profile`, `duplicate`, `existingVersion`, `labels`.

### `pick --batch`

```text
pick --batch <file.json> [--json]
```

Picks a candidate of each of several runs, confirmed once; the file lists `{run, candidate?, target?, profile?}` in JSON, each under pick's rules, with `final` applying per written entry. The form lists each entry's subject, run, candidate and any identity lock it approves; changed bytes or list exit 2 `plan_changed`. Headless settings answer only where they would per pick. `entry` names a failing entry; `entries` lists outcomes in order. See [Batch picks](../SKILL.md#batch-picks).

MCP tool: `pick_batch`, arguments `entries`.

### `intake`

```text
intake <file> --target <target directory> [--profile <profile>] [--json]
```

Lists exact byte matches in the target's library, old versions included, under `matches`. `outcome` is `distinct`, or `decision-required` with the outcomes `existing-version`, `keep-separate` and `exit` that pick chooses for a staged candidate. Different bytes are distinct. An unfetched Git LFS pointer exits 2. Read-only, free.

MCP tool: `intake`, arguments `file`, `target`, `profile`.

### `review`

```text
review <address> [--candidate <id>] [--version <n|sha256>] [--comment <text>] [--reply <id>] [--resolve <id>] [--reject <reason>] [--placeholder] [--frames <from-to>] [--cell <column,row>] [--time <start,end>] [--json]
```

Appends one annotation to a review record. The address is an asset's card, media or review record, or a run directory with `--candidate`. `--version` defaults to current.

- `--comment`: comments. Anchor it with `--frames`, `--cell` or `--time`, checked against the version.
- `--reply`: replies, with `--comment`, to the annotation it names.
- `--resolve`: closes a request; `--comment` is its note.
- `--reject`: rejects with a reason.
- `--placeholder`: marks that exact version as a placeholder, which a release `deliver` refuses.

Give at most one of `--reply`, `--resolve` and `--reject`. No confirmation, no spend. An agent comments only when asked, and never rejects or marks a placeholder unasked.

MCP tool: `review`, arguments `address`, `candidate`, `version`, `comment`, `reply`, `resolve`, `reject`, `placeholder`, `frames`, `cell`, `time`.

### `approve`

```text
approve <address> [--version <n|sha256>] [--json]
```

Approves a version not picked as final, or an older one. A person confirms it as a pick; headless settings exit 8, writing nothing. The digest covers the review record's head: a new annotation asks again. Sets the card's state to approved; the manifest's review stays pending. Only a person runs it.

MCP tool: `approve`, arguments `address`, `version`.

### `library adopt`

```text
library adopt (<address> | --asset <id>) --original <file> [--target <dir>] [--profile <profile.json>] [--bible <BIBLE.md>] [--json]
```

Hands off a person's edit of a picked asset's file as its next version. `--original` is the version the card locks (its sha256 must equal `lock.sha256`). Only a person runs it.

- Runs the free QA checks on the edit (exit 5 on failure). An audio edit must be a WAV; `notRun` names the recipe checks it skips.
- A person confirms it as a pick; headless settings exit 8.
- Re-renders the hand-off from the asset's run, signs it with C2PA credentials naming the original and runs the validator under pick's rules. A failure (exit 6) records no version and restores every file.
- A file equal to the current or an older version exits 2 `version_exists`.

MCP tool: `library_adopt`, arguments `address`, `asset`, `original`, `target`, `profile`, `bible`.

### `card edit`

```text
card edit <address> [--title <text>] [--description <text>] [--tag <tag>]... [--label <label>]... [--body <markdown>] [--field <name=value>]... [--json]
```

Changes a card's person fields. `--tag` or `--label` (repeatable) replaces the tags, resolving vocabulary aliases. `--body` replaces the Markdown after the front matter. `--field` sets a field Assetgrove does not own; a machine field exits 2 `card_field_owned`. No confirmation, no spend. An agent runs it only when asked.

MCP tool: `card_edit`, arguments `address`, `title`, `description`, `tag`, `label`, `body`, `field`.

### `card describe`

```text
card describe [<address>] [--propose] [--missing] [--target <dir>] [--profile <profile.json>] [--cap <usd>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

A vision model writes a card's `description` and `tags`, for one asset or, with `--missing`, every undescribed card. A person's text is never overwritten; such cards are `skipped`. `--propose` instead writes a proposal for `card accept` in the run directory, returning its path. Labels come only from the vocabulary.

MCP tool: `card_describe`, arguments `address`, `propose`, `missing`, `target`, `profile`, `cap`, `workItem`, `runs`, `round`.

### `card accept`

```text
card accept <proposal> --field <description|labels>... [--json]
```

Applies the named fields of a `card describe` proposal. A person confirms it as a pick, never headless settings. A stale source, a selected field edited since the proposal, or a label outside the vocabulary refuses the write. Free. Only a person runs it.

MCP tool: `card_accept`, arguments `proposal`, `field`.

## Library

### `library check`

```text
library check [--target <dir>] [--profile <profile.json>] [--json]
```

Checks the library at the profile's `library.root`. Each pick needs a card matching its review record, and media a `.gitattributes` filter; layout-only differences go under `needsRebuild`. Exits 6 `library_check_failed` with `error.problems` `[{file, code}]`. With `animation.facings`, a missing facing is `facing_missing`. Read-only. See [library](https://github.com/clockgrove/assetgrove/blob/main/docs/library.md).

MCP tool: `library_check`, arguments `target`, `profile`.

### `library rebuild`

```text
library rebuild [--target <dir>] [--profile <profile.json>] [--json]
```

Rewrites every card's machine fields, every `index.md` and `log.md`, the credits report and the review records' layout from the records; a rerun changes nothing. Problems the records cannot fix still exit 6.

MCP tool: `library_rebuild`, arguments `target`, `profile`.

### `library labels`

```text
library labels [--target <dir>] [--dry-run] [--apply] [--json]
```

Previews label mappings, collisions, unknown labels and affected cards from `.assetgrove/labels.json` (dry run by default). `--apply` normalizes known labels and keeps unknown ones. Collisions refuse every write.

MCP tool: `library_labels`, arguments `target`, `apply`.

### `library stats`

```text
library stats [--target <dir>] [--profile <profile.json>] [--json]
```

Counts assets by `kind` and `state` and the share of change requests approved within the next two versions. Read-only.

MCP tool: `library_stats`, arguments `target`, `profile`.

### `library worklist`

```text
library worklist [--target <dir>] [--profile <profile.json>] [--open] [--json]
```

Lists every review note with its `state` (`open` or `resolved`), anchor, source version and resolution; `--open` keeps open ones. Note text comes only under `sharedText`. Read-only.

MCP tool: `library_worklist`, arguments `target`, `profile`, `open`.

### `library relations`

```text
library relations [--target <dir>] [--profile <profile.json>] [--asset <id>] [--sha256 <hash>] [--json]
```

Lists recorded `derived-from`, `variant-of` and `part-of` links in both directions. `--asset` selects an asset and `--sha256` one of its versions. Reports changed sources and the downstream versions depending on them. Read-only.

MCP tool: `library_relations`, arguments `target`, `profile`, `asset`, `sha256`.

### `library diff`

```text
library diff [--target <dir>] --base <ref> --head <ref> [--json]
```

Compares committed asset versions, labels, reviews and tracked renditions between two Git refs, as pull-request Markdown or JSON. No checkout or fetch. Read-only.

MCP tool: `library_diff`, arguments `target`, `base`, `head`.

### `library drift`

```text
library drift [--target <dir>] [--profile <profile.json>] [--bible <bible>] [--json]
```

Lists `otherVersion`: assets made under another bible version, each with its cached `judgement`; `stale`, those judged to need redoing; and `modified`, whose file differs from the card's `lock.sha256`. No model call. Read-only.

MCP tool: `library_drift`, arguments `target`, `profile`, `bible`.

### `library judge-stale`

```text
library judge-stale [--target <dir>] [--profile <profile.json>] [--bible <bible>] [--asset <id>]... [--cap <usd>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

For each unjudged asset made under another bible version (or each `--asset`), makes one `bible-staleness` decision: redo it? Answers are cached in `<stateDir>/staleness/` for `library drift`. An asset without a local thumbnail stays unjudged (`noThumbnail`). An unversioned bible exits 2. A rerun replays its journal; a lost cache refills free.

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

Returns any tree address's `{address, contents}`, as `resources/read` does. `<asset>/card` and `log` are Markdown, `provenance` and `review` JSON, `image` a thumbnail of at most 512 px, `image/full` the file. Content over 64 KB becomes a `tooLarge: true` pointer. `--out` (CLI only) writes the addressed file. Read-only over MCP.

MCP tool: `cat`, arguments `address`, `target` (default: the server's project).

## Storage

See [docs/storage.md](https://github.com/clockgrove/assetgrove/blob/main/docs/storage.md).

### `storage set`

```text
storage set <asset> --level <level> [--target <target directory>] [--profile <profile.json>] [--json]
```

Sets a picked asset's storage level (`public`, `private` or `local`); a looser level than the card's exits 2 `storage_level_looser`. A restricted level lists the media in the card's `storage.files` and adds it to the managed block of `<target>/.gitignore`. Media Git already tracks goes under `tracked`.

MCP tool: `storage_set`, arguments `asset`, `level`, `target`, `profile`.

### `storage push`

```text
storage push [--target <target directory>] [--profile <profile.json>] [--dry-run] [--json]
```

Copies each private asset's media to the store `storage.store` names (a Git address, or `{ "use": "<name>" }` of an entry of `storage.stores`), as `sha256/<hex>`, after checking it against the card; local assets are skipped. No store exits 2 `storage_unset`; a store declared `"access": "read"` exits 2 `storage_denied` before it is touched; nested storage folders or an unknown scheme exit 2 `settings_invalid`. A missing file exits 6 `storage_missing`, differing bytes 6 `storage_checksum`.

Returns `store`, `objects` and `present` (each `{sha256, size}`), `bytes`, `pushed` and `assets`. `--dry-run` asks the store only `has` and moves nothing.

MCP tool: `storage_push`, arguments `target`, `profile`.

### `storage fetch`

```text
storage fetch [--target <target directory>] [--profile <profile.json>] [--dry-run] [--json]
```

Writes each private asset's media missing or differing here, from the store, after checking the copy (else exit 6, writing nothing). A store that refuses exits 2 `storage_denied`, `storage_unauthenticated` or `storage_expired`. Local assets go under `local`. Run it before a build needing the media.

Returns `store`, `objects` (`{path, sha256, size}`), `bytes`, `fetched`, `present`. `--dry-run` reads only local files and moves nothing.

MCP tool: `storage_fetch`, arguments `target`, `profile`.

### `storage prune`

```text
storage prune [--target <target directory>] [--repo <path>] [--apply <report>] [--json]
```

Lists unreferenced media hashes and sizes, saves the report in developer state and returns its digest. Repeat `--repo` to cover every mapped repository. Update local refs first. Forks and outside clones are invisible.

Only a person can confirm `--apply` for that digest. Check store, count, bytes and versioning. Without versioning deletion is permanent. Apply skips newly referenced or rewritten objects and lists individual refusals.

MCP tool: `storage_prune`, arguments `target`, `repo`, `apply`.

### `storage share`

```
storage share <asset> --until <time> [--target <target directory>] [--profile <profile.json>] [--json]
storage share --list [--json]
```

Returns a signed read link for one version. Give an absolute expiry with a time zone, up to seven days on S3 or R2. Anyone with the URL can read private media. Only a person can confirm the disclosure (exit 8 `confirmation_required`). Delegation cannot answer. `--list` shows unexpired local records without URLs.

MCP tool: `storage_share`, arguments `asset`, `until`, `list`, `target`, `profile`.

### `storage whoami`

```text
storage whoami [--target <target directory>] [--remote] [--probe-write] [--json]
```

Shows the identity the store uses and what it may do: `uri` (any password removed), `scheme`, `identity`, `auth`, `access`, `store`, `credentialSource` (variable names only), and each operation's state with how it was learned. `--remote` probes `has`, `get` and `list`; `--probe-write` writes one fixed object (`probe`, with `present`: whether it was already in place); a read-only MCP server does not offer it. A denial that may hide a missing object carries `mayBeAbsent`.

MCP tool: `storage_whoami`, arguments `target`, `remote`, `probeWrite`.

### `storage status`

```text
storage status [--remote] [--target <target directory>] [--profile <profile.json>] [--json]
```

Shows each asset's media files: `hydrated`, `pointer` or `missing`, whether the machine cache holds it (`cached`) and whether it is `pinned`, each object's `size` when recorded, the private `store` (null when none), plus the cache's size and limit. `--remote` asks the store each asset's level sends it to (network) and adds `remote`: `held`, `missing`, `denied` (with `mayBeAbsent` when the object may also be absent), `unknown` or `none`; an unset credential variable or a refused environment exits 2 `settings_invalid` before the store is asked.

MCP tool: `storage_status`, arguments `remote`, `target`, `profile`.

### `storage pin`

```text
storage pin <asset> [--target <target directory>] [--profile <profile.json>] [--json]
```

Marks the asset's media objects (each sha256) to stay on this machine, in `<stateDir>/storage/pins.json`.

MCP tool: `storage_pin`, arguments `asset`, `target`, `profile`.

### `storage evict`

```text
storage evict <asset>... [--cache] [--target <target directory>] [--profile <profile.json>] [--json]
```

Frees disk space, only for objects the store provably holds. Public media is checked by pushing its object id with `git lfs push`, then becomes a pointer kept out of this clone's `lfs.fetchexclude`; private media is deleted from the working tree and stays in the cache. A pinned file (2 `storage_pinned`), changed bytes or a public file without a matching staged LFS pointer (6 `storage_checksum`), an object the store lacks or holds corrupt (6 `storage_missing`, 6 `storage_checksum`), a symbolic link or a path leading out of the library (2 `storage_path_unsafe`), a private card without `storage.files` or a local asset refuses it before any write. With `storage.lfs.access: "read"`, nothing is uploaded. Pointer or missing files are listed under `skipped`; returns `evicted`, `skipped`. `--cache` releases the private cache's unpinned objects the store holds, prunes public LFS objects the remote holds (reachable or not; pinned objects stay), and deletes the git store's partial clone.

MCP tool: `storage_evict`, arguments `assets`, `cache`, `target`, `profile`.

### `storage unpin`

```text
storage unpin <asset> [--target <target directory>] [--profile <profile.json>] [--json]
```

Removes the marks `storage pin` set for the asset's media.

MCP tool: `storage_unpin`, arguments `asset`, `target`, `profile`.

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

Runs a recipe's operations in order, deterministically, writing outputs and provenance to `--out`. Local.

MCP tool: `recipe`, arguments `recipe`, `inputs`, `out`, `profile`, `digitalSourceType`.

### `ops`

```text
ops [--json]
```

Lists each operation's summary, parameters and engines. Local.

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

Delivers exact library versions through project recipes, with a `delivery.json` manifest, all or nothing. A missing item or collision exits 2 before writing.

A release delivery (no `--preview` or `--draft`) is the release gate. It refuses a placeholder version (`placeholder_selected`) and a third-party asset whose terms forbid commercial use, modification or redistribution (`origin_terms`); if the profile's `release` policy asks, also an unapproved version (`version_unapproved`) or a licence outside its window (`license_window`). `--preview` and `--draft` only report. See [the release gate](https://github.com/clockgrove/assetgrove/blob/main/docs/transform.md#the-release-gate).

MCP tool: `deliver`, arguments `selection`, `out`, `profile`, `preview`, `draft`.

### `atlas check`

```text
atlas check [--target <dir>] [--profile <profile.json>] [--json]
```

Re-reads every `atlas-pack` atlas the profile lists. Pages must match their recorded sha256, KTX2 pages decode within their error. Every picked sprite must be in the index with matching pixels. Exits 6 `handoff_check_failed` naming each page or frame; a profile without `atlas-pack` exits 2. Offline, for a game's CI.

MCP tool: `atlas_check`, arguments `target`, `profile`.

### `disclosure`

```text
disclosure [<root>] [--selected <media-path>]... [--out <file>] [--json]
```

Reads cards and provenance under `<root>` (default `.`), never prompt text; reports assets by kind and source type, models, providers and terms, with text for Steam's AI survey and itch.io's AI tags. `--selected` (repeatable, from the library root) limits it to a release's files. `--out` writes Markdown inside the current directory. No compliance claimed. See [disclosure](https://github.com/clockgrove/assetgrove/blob/main/docs/disclosure.md).

MCP tool: `disclosure`, arguments `root`, `out`, `selected` (array of media paths).

## Spend and runs

### `estimate`

```text
estimate <command> [--args <json>] [--work-item <label>] [--provider-script <module>] [--json]
```

Runs a paid command's plan step, returning its dry run's JSON under its name. `--args` holds its tool arguments. The digest is the request's sha256. A forecast exceeding a cap exits 3. A free or unknown command, or one free under these settings, exits 2.

MCP tool: `estimate`, arguments `command`, `args`, `workItem`.

### `confirm`

```text
confirm <hex> [--json]
```

Confirms a pending spend, pick, write, policy, command or settings request at a terminal. Only a person runs it.

- Spend, pick, write and policy requests write `<configDir>/confirmations/<hex>.json`. A pick with no candidate asks which one.
- A policy request is a borderline prompt-policy answer, which only a person clears.
- A command a file names (a validator, a material command, a provider script) writes `<configDir>/approvals/<hex>.json`. Headless settings ignore these: list the hash in `commands.approved` instead.
- A settings request writes its fields into the settings file.

What it shows is rebuilt from what the id hashes. Without a TTY, a pending request, or a request that still makes that id, it exits 2. A decline exits 8 `confirmation_declined`. CLI only.

### `spend`

```text
spend <status|check> [--provider <id>] [--work-item <label>] [--profile <profile.json>] [--provider-script <module>] [--json]
```

- `status`: the ledger (`<stateDir>/spend.jsonl`), the caps, the last 24 hours' and the work item's spend, each limit's `credits` and `spentEstimatedUsd` (the part of its spend that is a list-price estimate, when some is), each spend hold, whether acknowledged, with `next` (what clears it), and `expiredLookups`. `--profile` adds its limits and `project`: `{target, projectLimitUsd, spentUsd, remainingUsd, forecastUsd}`, `null` without `spend.projectLimitUsd`.
- `check`: per provider (`--provider` narrows it), whether a limit is declared and verified: a `prepaid` limit with `usd` by a balance, a `key-budget` by OpenRouter's key; a contradiction exits 3 `provider_limit_mismatch`. `--provider-script` names the scripted provider's module.

Spends and writes nothing.

MCP tool: `spend`, arguments `action`, `provider`, `workItem`, `profile`.

### `spend reconcile`

```text
spend reconcile [--provider-script <module>] [--json]
```

Retries each pending lookup of unreported per-call costs in `<stateDir>/reconcile.jsonl`. A ledger-provider gap above the margin appends a spend hold: paid commands exit 3 `spend_hold` until acknowledged. Lookups unanswered past `reconcile.pendingMaxAgeHours` fail. Paid runs retry them first. Spends nothing. See [docs/settings.md](https://github.com/clockgrove/assetgrove/blob/main/docs/settings.md#reconcile).

MCP tool: `spend_reconcile`, no arguments.

### `spend batch`

```text
spend batch <file.json> [--provider-script <module>] [--json]
```

One spend confirmation for a JSON list of paid runs, `{command, args}` each as `estimate` takes. Accepting spends nothing; call each of `runs` before any pick. Each runs once unasked, under every cap; `run.json` names the batch. A changed run asks alone. `entry` names a run refusing the list.

MCP tool: `spend_batch`, arguments `runs`.

### `runs list`

```text
runs list [--runs <dir> | --remote] [--json]
```

Lists each run directory under `--runs` (default `.assetgrove/runs`) with its command, digest, `status` (`running`, `finished`, `failed` or `interrupted`), times, attempts, call count, forecast and cap. Read-only.

Use `--remote` without `--runs` to list archived runs by ID, latest archive time, size in bytes, candidate count and whether a candidate was picked. Missing objects mark a run incomplete.

MCP tool: `runs_list`, arguments `runs`, `remote`.

### `runs remove`

```text
runs remove <run> [--json]
runs remove --before <time> [--json]
runs remove --apply <report> [--json]
```

Supply one archived run ID or use `--before` with an ISO timestamp including a time zone to select runs last archived before that time. Both forms save a report of all selected records and media no other archived run names. Neither deletes anything.

Pause uploads before applying the report digest with `--apply`. The command exits 8 until a person confirms that report. Without versioning, deletion is permanent. Library objects stay untouched.

MCP tool: `runs_remove`, arguments `run`, `before`, `apply`.

### `runs show`

```text
runs show <r-16hex> [--runs <dir>] [--json]
```

Shows one run: its `request`, `state`, `record` and each journaled call's operation, provider, model and cost, with `credits` for a call metered in credits (its dollars then marked an estimate from list prices when `costSource` is `estimate`). Unknown id exits 2. Read-only.

MCP tool: `runs_show`, arguments `run`, `runs`.

### `runs push`

```text
runs push <r-16hex> [--runs <dir>] [--json]
```

Archive a run from the runs directory to the separate `storage.runs` store. Only push a run the user wants to share, including prompts and unpicked candidates. Push verifies existing media before reuse. Save the returned `snapshot` digest.

MCP tool: `runs_push`, arguments `run`, `runs`.

### `runs fetch`

```text
runs fetch <r-16hex> [--runs <dir>] [--snapshot <digest>] [--json]
```

Restore an archived run from `storage.runs` into a new directory under `--runs`. Use `--snapshot` with the digest from push to choose among versions. Fetch needs read access and only lists snapshots when no digest is given. Pass the restored directory to `pick`.

MCP tool: `runs_fetch`, arguments `run`, `runs`, `snapshot`.

### `status`

```text
status [--target <dir>] [--json]
```

Where the project stands, for a new session to pick it up: `subjects` with each one's picked look (its identity lock, `null` until a turnaround is picked), `approved` assets, `openRuns` (running, interrupted, failed, or staged with no pick), `holds` and `today`'s spend as `spend status` gives them, and `lessons`. Each open run lists `previews` and `next` (`resume`, `pick`, `wait` or `change-spec` after QA exhaustion). Each hold names the tool to clear it. `pickedRuns` lists `runId`, `candidate` and destination `target`. A lesson is a candidate its checks rejected (`failed` check ids and reasons) or a person rejected in `review` (text only under `sharedText`). `fixedBy` is the later run of the same kind, subject, asset and animation family whose candidate was picked, with the spec paths that `changed`; other later runs are listed under `laterRuns`. A record that cannot be read is listed under `problems` (the bible's under `bibleProblem`). `--target` defaults to the Git top level. Read-only and free.

MCP tool: `status`, argument `target`.

### `runs status`

```text
runs status <id> [--json]
```

Where a `running: true` call stands: `status` (`working`, `completed`, `failed`), `runs`, and `notKept` (`path`, `message`) when its result could not be kept on disk. Read-only.

MCP tool: `runs_status`, argument `id`.

### `runs result`

```text
runs result <id> [--json]
```

Returns that call's result, or `running: true` after 40 s. Never pays.

MCP tool: `runs_result`, argument `id`.

## Server

### `mcp`

```text
mcp [--read-only] [--target <dir>] [--work-item <label>] [--provider-script <module>]
```

Serves one MCP tool per command but `mcp` over stdio. Each tool returns its command's JSON document as `structuredContent`, with `isError` when not ok and `form` when it asked a person (`accepted`, `declined`, `cancelled`, `unavailable`). File paths are local to the server.

- A paid call with a `progressToken` gets `notifications/progress` at least once per job. A run survives a dropped client; repeating the request resumes it.
- A call still going after 45 s answers `running: true`: `taskId`, `runs`, `collect` (`runs_result`).
- A paid call whose request declares the MCP tasks extension (`io.modelcontextprotocol/tasks`) answers at once with a task under the same `taskId`; the task ends with the call's result, its status message follows the run, and `tasks/cancel` stops the run as a stop does (no new paid call; repeating the request resumes it and pays nothing twice).
- Serves the library of `--target` (default the Git top level) as `asset://<game>/` resources, with subscriptions.
- `--read-only` serves only tools that never write, pick or spend.
- A refused TLS or proxy variable never stops the server; key-sending tools exit 2 with `error.fix`.

Stdout carries the protocol; logs go to stderr.

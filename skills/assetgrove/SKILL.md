---
name: assetgrove
description: Load when you need the Assetgrove CLI or its MCP server to plan, generate, import, check or transform game assets within a cost cap and stage the results, with QA and provenance, for a human to pick, including setting it up for a developer new to it, whether 2D art, sound (sfx, ambience, music) or 3D models (characters, props), or files the developer already has (stage-source, import, render-sprite); and for library work on picked assets (review, approval, storage levels, the credits report, delivery, disclosure, atlas checks). Lists every command with its options, what it spends and whether it writes into the target, plus the exit codes, environment, network hosts, the steps only a person takes and what a delegation lets an agent confirm.
---

# Assetgrove

Assetgrove generates game assets through generation models and stages those that pass QA, with provenance, for a person to pick. It also imports sheets and files, checks animation and identity, and transforms media locally.

Run it as `npx @clockgrove/assetgrove@<version> <command>`, or `assetgrove` (`pnpm exec assetgrove`) when the game pins it as a dev dependency.

## Contract

- Pass `--json` to every command except `mcp`. Stdout is one JSON document with `ok`, `exitCode`, `command` and, on refusal, `error: { code, message }` (a spend-limit refusal adds `error.limit`). Over MCP, `form` is `accepted`, `declined`, `cancelled` or `unavailable`.
- Logs go to stderr. A command prompts only on a terminal, never in an agent's shell; one that needs a person exits 8.
- `assetgrove --help` lists the commands. `assetgrove <command> --help` prints that command's usage and rules (with `--json`, in `usage`). `--version` prints the version.

## The rule

**Agents may plan, apply authorized plans, stage, generate and import, check, fix frames and run local operations. Dry-run every paid command first.** Assetgrove never marks anything approved. Hand the person the run or import directory and candidate IDs.

Only a person:

- runs `pick` (unless delegated), `approve`, `library adopt`, `card accept` and `write-families`;
- sets a grouping's `status` to `confirmed`;
- confirms spend, a pick or a write, or runs `assetgrove confirm`;
- fixes an identity record that `identity-check` reports as disagreeing;
- raises a cap or a spend limit. Never raise one; ask.

Headless settings are the operator's, never an agent's. Without a delegation, an agent may start only a batch pick, which a person confirms: see [Batch picks](#batch-picks).

### Delegation

Only the developer sets `delegation` (`{by, scopes, note?}`), in the developer settings outside the repository; `settings change` cannot write it. `init`, `doctor` and `settings show` show it. Within a listed scope, the agent's own call answers a confirmation a person would otherwise give. Its record has method `delegated`, `delegatedBy`, `scope`, `client` and `selfReported: true`.

- `pick`: `pick`, a turnaround pick and `pick_batch`. The pick must name its candidate (`--candidate`, or `candidate` in every batch entry), else exit 2. A pick with `--labels` is never delegated.
- `spend`: Spend confirmations only. Every cap and limit still applies.
- `command`: The exact hash of a gated command (a validator, a material command, a provider script, a pack tool), for that run only.

`approve`, `library adopt`, `card accept`, `write-families`, a borderline prompt-policy clearance and `settings change` are never delegated. See [docs/settings.md](https://github.com/clockgrove/assetgrove/blob/main/docs/settings.md#delegation).

Codex cloud tasks confirm via [GitHub approval](references/github-approval.md).

## Packs

`find`, `search index` and `search status` need the `@clockgrove/assetgrove-search` package, listed by a person under `extensions` in the developer settings. Without it, help and the tool list omit them and a call exits 2 `extension_unavailable`. Its [assetgrove-search](https://github.com/clockgrove/assetgrove/tree/main/packages/assetgrove-search/skills/assetgrove-search/SKILL.md) skill describes them. `assetgrove extensions add <name>` installs the version core loads, proposes the settings change listing it (one confirmation, with caps and limits) and runs its setup. `assetgrove extensions setup <name>` reruns a pack's setup, such as the search model download; `assetgrove extensions` shows each download's size first.

The `@clockgrove/assetgrove-godot` pack adds presets `godot:sprite-frames`, `godot:tile-set`, `godot:gltf` and `godot:audio`, built by a pinned headless Godot. Its [assetgrove-godot](https://github.com/clockgrove/assetgrove/tree/main/packages/assetgrove-godot/skills/assetgrove-godot/SKILL.md) skill describes them.

## Suggested flow

### Pick up an existing project

With `.assetgrove/profile.json` present, first run `status --json` (the `status` tool; `--target <dir>`). It is free and writes nothing. Never ask the person for a hand-off; continue from it:

- Open runs: finish them, or hand the person the run and candidate IDs for a pick.
- Spend holds: report them.
- Lessons (each rejected candidate's failed checks and the later fixing run): apply before restaging.

### Set up a target

For a project with no profile yet. With a developer new to Assetgrove, follow [the first run](references/first-run.md) from their first message, before anything is installed: it orders what to check, say and ask. In a Claude cloud session, follow [cloud sessions](references/cloud-session.md).

1. Run `doctor`; while `ready.now` is false, run `ready.fixes` in order. `init --preview` lists every change and writes nothing; `init` makes them. Its `steps` give the key recipe for their harness, `settings_change` for caps and provider `limits` (one confirmation), and `spend check`. A limit's `provider` is one of the `settings` step's `providerIds` (`vercel-ai-gateway` without a settings file). A paid command before any provider is declared exits 2 `route_unavailable`; its `error.providerIds` are the ids to declare.
2. Draft the bible with the person from `bibleQuestions`. Relay `providers` as given (pages, limits, `receives`).
3. `bible describe` the bible, write a brief, run `plan`, show the person the plan, and `apply` it once approved.

`--bible` is the target's `.assetgrove/art-direction/BIBLE.md`. `stage`, `generate-sheet`, `import` and `look-dev` also need subject reference images and, for 2D, a `perspective` sample. A bible fresh from `init` has neither: use `plan` and `apply` until then. See [generation knobs](https://github.com/clockgrove/assetgrove/blob/main/docs/generation-knobs.md).

### Stage candidates

Write a `character-3d` or `prop-3d` spec per [3D specs](references/specs-3d.md).

1. `stage --dry-run --json`: check the planned calls and the forecast. For `character-3d`, name each `plan.clips[]` family whose `delivery` is `map` (may come back missing) or `cannot` (will).
2. `stage --json`. A paid run exits 8 `confirmation_required` until a person confirms the spend (`assetgrove confirm <id>` at a terminal); give them the id, then rerun.
3. Report `unusableSpend` (rejected candidates' and missing clips' cost).

### Before a pick

Forms hold no pictures, so just before `pick` or `pick_batch`, send the run result's `previews` in order, with their captions. An iPhone turns a `.usdz` in chat; from Files, it stands in the room at real size.

New-image calls send the bible's `styleReferences`, up to the route's count. Never edit that list without the person; suggest a refresh when approved art shows the look better. See [style references](https://github.com/clockgrove/assetgrove/blob/main/docs/style-references.md).

### Make a subject's references from photos

1. Ask for photos as [the first run](references/first-run.md#2-photos-of-each-subject) does. `turnaround --check-photos --json`, `--dry-run` first, reports each `missing` view; more are optional.
2. Likewise `turnaround --json`. They `pick --run <run> --candidate <id>` (no `--target`), writing the bible's views and identity lock.
3. Several subjects: confirm every check and sheet once with `spend_batch`, starting each before any pick, which rewrites the bible. After the picks, batch the 3D `stage` runs.

Photos reach only `turnaround` and `reference-view` providers. No policy judges images: the person answers for what they show. See [turnaround](https://github.com/clockgrove/assetgrove/blob/main/docs/turnaround.md).

### Fill a character's directions

When `library check` reports `facing_missing`, run `fill-facings --dry-run --json` and show the person `steps`. A missing facing is mirrored from its opposite (free) or generated (paid). For a character with a one-sided feature, list the facing in the spec's `generateFacings`. With a rigged `.glb` as the spec's `model` and a profile `camera`, generated facings are rendered free from the model.

Once they confirm the spend, run it (one import per direction). The person reviews and confirms each `grouping.json` and runs `write-families`. Show each direction's `handedness` reasons (advisory when generated). A mirror that would flip a one-sided feature of the identity lock fails (exit 5): rerun with that facing in `generateFacings`.

Then check the set: `animation-qa --action <action> --subject <subject> --target <dir> --profile <profile.json>` (add `--bible` for identity). See [animation](https://github.com/clockgrove/assetgrove/blob/main/docs/animation.md#filling-a-direction-set).

### Animation cycles

`generate-sheet` draws a whole cycle as one sheet. `generate-sheet --technique video` animates the key pose with an image-to-video model, and needs the developer's approved FFmpeg (`audio.ffmpeg`). Choose video when sheets drift between frames or motion has many in-betweens; it costs more per accepted strip, so dry-run both. See [the video route](https://github.com/clockgrove/assetgrove/blob/main/docs/sheet-import.md#the-video-route).

`render-sprite` draws a `.glb` at the profile's camera into a free still or strip: [rendered sprites](https://github.com/clockgrove/assetgrove/blob/main/docs/rendered-sprites.md).

### A four-legged 3D character

When the provider's rig or clips fail a four-legged `character-3d` candidate, use the packaged shared rig. In the target profile's `model3d`, set `rig` to `{ "template": "assetgrove:quadruped-plantigrade", "kind": "quadruped" }` and `gaits.walk` to `"assetgrove:quadruped-plantigrade-walk"`. For an animal that walks on its toes, name `assetgrove:quadruped-digitigrade` and `assetgrove:quadruped-digitigrade-walk` instead. No file is copied. `stage` then makes no provider rig or clip call, and `rig` re-rigs an existing model, free. See [the shipped rigs](https://github.com/clockgrove/assetgrove/blob/main/rig/README.md).

### After a pick

- `review` and `card edit` ask no confirmation: when asked, an agent may comment or reply with `review` and edit a card's person fields with `card edit`. Never run `review --reject` or `review --placeholder` unless told to.
- `card describe <address> --propose` writes a suggestion, not the card; check its `--dry-run` forecast first. Give the person the proposal path. They apply it with `card accept <proposal> --field description` and/or `--field labels`.
- Every asset has a storage level, public < private < local, never looser than its origin's terms allow. `storage set`, `storage push` and `storage fetch` change it and move private media. See [docs/storage.md](https://github.com/clockgrove/assetgrove/blob/main/docs/storage.md).

## Batch picks

When several runs wait for a pick, send every run's `previews` and ask for every choice in one reply, then call `pick_batch` once with every entry, `{run, candidate?, target?, profile?}`. A person confirms the one form; never answer it yourself. Only a `pick` delegation does, with every entry naming its `candidate`.

- An entry whose candidate exactly matches a tracked version fails the batch: pick that run alone, where a person chooses the duplicate outcome.
- A failing entry writes nothing for the whole batch; fix it and retry.
- A validator rejecting an entry exits 6 `validator_rejected` after every entry is written.
- If a write fails after shared `atlas-pack` pages were written, `unwrittenInAtlas` lists the entries to pick again.

## Commands

[The command reference](references/commands.md) lists every command with its options and MCP tool. Staging commands write under `.assetgrove/` in the working directory by default.

Only these write into the target: `init`, `bible preset`, `migrate`, `pick`, `pick --batch`, `write-families`, `review`, `approve`, `card edit`, `card accept`, `library adopt`, `library rebuild`, `library labels` (with `--apply`), `storage set`, `storage fetch`, and `mcp` through the tools that serve them. A turnaround `pick` writes beside the bible.

## Hand-off

The profile's `handoff` lists presets, applied in order at `pick` and `write-families`. Core's are `manifest` (default), `atlas-json`, `aseprite-json`, `atlas-pack`, `unity` and `tiled`; packs add their own. See [docs/handoff.md](https://github.com/clockgrove/assetgrove/blob/main/docs/handoff.md).

- A `unity` or `tiled` hand-off whose file the developer changed in a part the preset owns exits 6 `handoff_check_failed` with a `conflict:` problem. Tell the person which part.
- `atlas check` re-reads every committed `atlas-pack` atlas offline, for a game's CI.
- For a Three.js game, follow [docs/threejs.md](https://github.com/clockgrove/assetgrove/blob/main/docs/threejs.md) to put a picked 3D model in a scene. Ask before adding a file or dependency.
- Every library write rewrites the credits report (`credits.report.json`, `credits.report.md`) at the library root. `library check` reports a stale one (`credits_stale`).

## Sound

The audio kinds `sfx`, `ambience` and `music` are staged as WAV masters checked for loudness, true peak and, where the spec declares a loop, loop points. `audio.loudness` has no default: audio kinds are refused at plan until the person sets it, as `init`'s `audioQuestions` ask. The `audio` role's routes call Stability (`STABILITY_API_KEY`) and ElevenLabs (`ELEVENLABS_API_KEY`, and its SDK `@elevenlabs/elevenlabs-js` beside Assetgrove; a free tier is refused). With both configured, the person sets `roles.audio`. `stage-source` makes a sound the developer has (WAV, Ogg or M4A) a master with no model call. See [docs/audio.md](https://github.com/clockgrove/assetgrove/blob/main/docs/audio.md) and the [audio routes](https://github.com/clockgrove/assetgrove/blob/main/docs/settings.md#audio-routes).

## Exit codes

| Exit | Meaning                 | Codes                                                                                                                                                                                                                                                                                                                                                                                              |
| ---- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | success                 |                                                                                                                                                                                                                                                                                                                                                                                                    |
| 1    | internal error          | `internal_error`                                                                                                                                                                                                                                                                                                                                                                                   |
| 2    | invalid input           | `invalid_input`, `not_ready`, `settings_invalid`, `key_tracked`, `git_required`, `lfs_required`, `format_unsupported`, `extension_unavailable`, `extension_refused`, `extension_conflict`, `route_unavailable`, `embedder_changed`, `plan_changed`, `run_in_progress`, `command_refused`, `asset_id_reserved`, `asset_conflict`, `version_exists`, `version_changed`, `card_field_owned`, `provenance_mismatch`, `restricted_media_public`, `storage_level_looser`, `storage_unset`, `storage_failed`, `storage_path_unsafe`, `github_approval_refused` |
| 3    | spend refused           | `cap_refused`, `provider_limit_undeclared`, `provider_limit_mismatch`, `spend_hold`                                                                                                                                                                                                                                                                                                                |
| 4    | provider error          | `provider_error`, `install_failed`                                                                                                                                                                                                                                                                                                                                                                 |
| 5    | QA found nothing        | `qa_found_nothing`                                                                                                                                                                                                                                                                                                                                                                                 |
| 6    | written output rejected | `validator_rejected`, `handoff_check_failed`, `library_check_failed`, `storage_checksum`, `storage_missing`                                                                                                                                                                                                                                                                                                                             |
| 7    | licence refused         | `license_refused`                                                                                                                                                                                                                                                                                                                                                                                  |
| 8    | a person must confirm   | `confirmation_required`, `confirmation_declined`, `github_approval_pending`                                                                                                                                                                                                                                                                                                                                          |
| 9    | prompt refused          | `prompt_refused`                                                                                                                                                                                                                                                                                                                                                                                   |

Decide on the exit and `error.code`, not the message.

- 1: also `identity-check` when a record disagrees or could not be checked (no `error`).
- 3: the run's cap or a spend limit across runs, also when a dry-run forecast is over either.
- 4: a missing key a call needs (`VERCEL_AI_GATEWAY_API_KEY`, or `TRIPO_API_KEY` for a 3D stage), or every candidate failed to generate.
- 5: no candidate passed, or a check failed.
- 6: a hand-off preset's check or the target's validator rejected what was written (`error.problems` lists each), `library check` found records that disagree, or a stored file's bytes are wrong or missing.
- 7: the provider's output grant or a third-party origin's terms do not allow the output. Nothing is written.
- 9: the prompt text names a blocklisted artist, studio, game, character or person, or the prompt-policy model check refused it (`error.policy`). A blocklist refusal spends nothing; a model-check refusal, only that check. Describe the look in plain words. A borderline answer exits 8 with confirmation kind `policy`, which only a person clears. See [prompt policy](https://github.com/clockgrove/assetgrove/blob/main/docs/prompt-policy.md).

A model-backed QA check (a vision verdict, identity flicker, holes, look-dev markings) filters only where measured stable on the run's model. Otherwise its reasons are advisory: marked `shadow`, never filtering a candidate or causing exit 5. The run's `filtering: [{check, state, cause?}]` says which: `state` is `filtering` or `advisory`, and `cause` is `no-entry` or `model-differs`.

## Environment

- `VERCEL_AI_GATEWAY_API_KEY` or `OPENROUTER_API_KEY`: the gateway's or OpenRouter's key. Not needed for `--dry-run` or `--provider-script`.
- `TRIPO_API_KEY`: the Tripo key, for the 3D calls of a `character-3d` or `prop-3d` stage.
- `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `STABILITY_API_KEY`, `ELEVENLABS_API_KEY`: the direct adapters' keys, read when the settings configure that provider. A provider's `keyEnv` renames its variable.
- Keys come only from the server's environment, never the agent's shell; `docs/keys.md` has each harness's recipe.
- `--provider-script <module>` answers every model call from a module whose default export is `{ image, vision }`. Its calls are free and unrecorded; `--cap` applies.
- Caps come from the developer settings: `caps.runUsd`, `caps.dailyUsd` (last 24 hours) and `caps.workItemUsd`. `--cap`, a run options file's `capUsd` and a command's own lower default only lower the run cap; `capSource` names which applied. A profile's `spend.dailyLimitUsd` and `spend.workItemLimitUsd` lower the other two.
- Every paid call is recorded in `<stateDir>/spend.jsonl`. A call crossing a cap exits 3. `--dry-run` shows the spend left under each.
- A paid call to a provider whose settings entry has no `limit` exits 3 `provider_limit_undeclared`. `spend check` compares declared limits with the provider's balance; `settings check` validates the settings.
- Name the work item with `--work-item` or `ASSETGROVE_WORK_ITEM`; without one, only the daily cap applies.

## Network

| Host                                                                         | Reached by                                                                                                                       |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `ai-gateway.vercel.sh`                                                       | Paid commands (those `estimate` takes) whose routes are on the gateway. A `baseURL` on the gateway entry in the settings moves it. |
| `openrouter.ai`, `api.openai.com`, `api.anthropic.com`, `api.stability.ai`, `api.elevenlabs.io` | Only operations the settings route there.                                                                              |
| `api.tripo3d.ai`, and the download URL each Tripo task returns               | `stage` of a `character-3d` or `prop-3d` spec.                                                                                   |
| Each gateway, OpenRouter or Tripo key                                        | `spend check` and `settings check`, to read the balance. Free.                                                                   |
| `api.elevenlabs.io` (`GET /v1/user/subscription`)                            | When that provider is configured: `doctor`, the plan step of a request with a job routed to it (`--dry-run` too), and each call. |
| Each provider with a pending cost lookup                                     | `spend reconcile`, and the start of each paid run. Free.                                                                         |
| The store `storage.store` names (Git)                                        | `storage push` and `storage fetch`.                                                                                              |
| The hosts a pack's setup names                                               | `extensions setup`.                                                                                                              |
| `api.github.com`                                                             | `githubApproval` confirmations.                                                                                                  |
| The download origin of each listed pack's setup (`HEAD`, such as `huggingface.co`, `github.com`) | `doctor` without `--offline`, when a listed pack declares them. Free. |

Nothing else reaches a host (`--provider-script` none). `pick` and `write-families` run the target's validator command locally.

---
name: assetgrove
description: Load when you need the Assetgrove CLI or its MCP server to plan, generate, import, check or transform game assets within a cost cap and stage the results, with QA and provenance, for a human to pick, whether 2D art, sound (sfx, ambience, music) or 3D models (characters, props), or files the developer already has (stage-source, import, render-sprite); and for library work on picked assets (review, approval, storage levels, the credits report, delivery, disclosure, atlas checks). Lists every command with its options, what it spends and whether it writes into the target, plus the exit codes, environment, network hosts, the steps only a person takes and what a delegation lets an agent confirm.
---

# Assetgrove

Assetgrove generates game assets through generation models and stages the ones that pass QA, with provenance, for a person to pick. It also imports sheets and files, checks animation and identity, and transforms media locally.

Run it as `npx @clockgrove/assetgrove@<version> <command>`, or as `assetgrove` (`pnpm exec assetgrove`) when the game pins it as a dev dependency.

## Contract

- Pass `--json` to every command except `mcp`. Stdout is one JSON document with `ok`, `exitCode`, `command` and, on refusal, `error: { code, message }`. A spend-limit refusal also carries `error.limit`.
- Logs go to stderr. A command prompts only when stdin and stderr are a terminal. An agent's shell is not one, so a command that needs a person exits 8.
- `assetgrove --help` lists the commands. `assetgrove <command> --help` prints one command's usage and full rules; with `--json`, its `usage` field holds the text. `--version` prints the version as plain text.

## The rule

**Agents may plan, apply authorized plans, stage, generate and import, check, fix frames and run local operations. Dry-run every paid command first.** Assetgrove never marks anything approved. Hand the person the run or import directory and the candidate IDs instead.

Only a person:

- runs `pick` (unless delegated), `approve`, `library adopt`, `card accept` and `write-families`;
- sets a grouping's `status` to `confirmed`;
- confirms spend, a pick or a write, or runs `assetgrove confirm`;
- fixes an identity record that `identity-check` reports as disagreeing;
- raises a cap or a spend limit. Never raise one; ask.

Headless settings are the operator's, never an agent's. Without a delegation, the one pick an agent may start is a batch pick, which a person confirms: see [Batch picks](#batch-picks).

### Delegation

Only the developer sets `delegation` (`{by, scopes, note?}`), in the developer settings outside the repository. `settings change` cannot write it. `init` and `doctor` show it, and `settings show` lists it. Within a listed scope, the agent's own call answers a confirmation that would otherwise ask a person. It is recorded with method `delegated`, `delegatedBy`, `scope`, `client` and `selfReported: true`.

| Scope     | Answers                                                                                                                                                     |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pick`    | `pick`, a turnaround pick and `pick_batch`. The pick must name its candidate (`--candidate`, or `candidate` in every batch entry), else exit 2. A pick with `--labels` is never delegated. |
| `spend`   | Spend confirmations only. Every cap and limit still applies.                                                                                                |
| `command` | The exact hash of a gated command (a validator, a material command, a provider script, a pack tool), for that run only.                                    |

`approve`, `library adopt`, `card accept`, `write-families`, a borderline prompt-policy clearance and `settings change` are never delegated. See [docs/settings.md](https://github.com/clockgrove/assetgrove/blob/main/docs/settings.md#delegation).

## Packs

`find`, `search index` and `search status` need the `@clockgrove/assetgrove-search` package, listed by a person under `extensions` in the developer settings. Without it, help and the tool list leave them out and a call exits 2 `extension_unavailable`. Its [assetgrove-search](https://github.com/clockgrove/assetgrove/tree/main/packages/assetgrove-search/skills/assetgrove-search/SKILL.md) skill describes them. `assetgrove extensions add <name>` switches a pack on in one step: it installs the version core loads, proposes the settings change that lists it (one confirmation, which can carry caps and a provider limit too) and then runs its setup. `assetgrove extensions setup <name>` reruns a pack's setup, such as the search model download; `assetgrove extensions` shows each download's size first.

The `@clockgrove/assetgrove-godot` pack adds the hand-off presets `godot:sprite-frames`, `godot:tile-set`, `godot:gltf` and `godot:audio`, built by a pinned headless Godot. Its [assetgrove-godot](https://github.com/clockgrove/assetgrove/tree/main/packages/assetgrove-godot/skills/assetgrove-godot/SKILL.md) skill describes them.

## Suggested flow

### Set up a target

1. Run `doctor` and read `ready`: while `ready.now` is false, run `ready.fixes` in order and run `doctor` again. Then run `init`, then walk the person through the `steps` it returns. These cover the key recipe for their harness, `settings_change` for the caps and provider limit (the person confirms), and `spend check`. Pass `settings_change` a `provider` from the `settings` step's `providerIds` (`vercel-ai-gateway` with no settings file), never another name: an id that is neither a settings entry nor a core adapter id exits 2. A paid command run before any provider is declared exits 2 `route_unavailable`; its `error.providerIds` are the ids to declare.
2. Draft the bible with the person from `bibleQuestions`. Show them `providers`: where each route sends data.
3. `bible describe` the bible, write a brief, run `plan`, show the plan to the person, and `apply` it once they approve.

`--bible` is the target's `.assetgrove/art-direction/BIBLE.md`. `stage`, `generate-sheet`, `import` and `look-dev` also need reference images of the subject and, for 2D, a `perspective` sample. A bible fresh from `init` has neither, so use `plan` and `apply` until the person adds them. See [generation knobs](https://github.com/clockgrove/assetgrove/blob/main/docs/generation-knobs.md).

### Stage candidates

1. `stage --dry-run --json`: check the planned calls and the forecast. For `character-3d`, name each `plan.clips[]` family whose `delivery` is `map` (may come back missing) or `cannot` (will).
2. `stage --json`. A paid run exits 8 `confirmation_required` until a person confirms its spend (`assetgrove confirm <id>` at a terminal). Give the person the id, then run it again.
3. Hand the run directory and candidate IDs to the person. Report `unusableSpend`: rejected candidates' and missing clips' cost.

New-image calls send the bible's `styleReferences`, up to the route's count. Never edit that list without the person. Suggest refreshing it when they approve art that shows the look better. See [style references](https://github.com/clockgrove/assetgrove/blob/main/docs/style-references.md).

### Make a subject's references from photos

1. Tell the person which photos to give: one per view (front, three-quarter, side, back), each showing the whole subject (`turnaround --help` has guidance). Offer both ways: pick from their camera roll, or take them now.
2. Run `turnaround --check-photos --dry-run --json` with `--subject` and each `--photo`, then without `--dry-run` once they confirm the spend. Tell them each `missing` view and its `coverage` guidance; a missing view is drawn from the others, so more are optional.
3. Run `turnaround --dry-run --json`, then `turnaround --json` once they confirm. Show them the run's `contact.png`; they run `pick --run <run> --candidate <id>` (no `--target`), which writes the views and identity lock into the bible.

Photos go only to the turnaround and `reference-view` routes' providers. The prompt policy cannot judge an image: what photos show is the person's responsibility. See [turnaround](https://github.com/clockgrove/assetgrove/blob/main/docs/turnaround.md).

### Fill a character's directions

When `library check` reports `facing_missing`, run `fill-facings --dry-run --json` and show the person `steps`. A missing facing is mirrored from its opposite (free) or generated (paid). List a facing in the spec's `generateFacings` for a character with a one-sided feature. With a rigged `.glb` as the spec's `model` and a profile `camera`, generated facings are rendered from the model instead, free.

Once the person confirms the spend, run it. It writes one import per direction. The person reviews each `grouping.json`, confirms it and runs `write-families`. Show them each direction's `handedness` reasons; a generated direction's are advisory. A mirror that would flip a one-sided feature of the identity lock fails (exit 5): run again with that facing in `generateFacings`.

Then check the set with `animation-qa --action <action> --subject <subject> --target <dir> --profile <profile.json>` (add `--bible` for identity). See [animation](https://github.com/clockgrove/assetgrove/blob/main/docs/animation.md#filling-a-direction-set).

### Animation cycles

`generate-sheet` draws a whole cycle as one sheet. `generate-sheet --technique video` animates the key pose with an image-to-video model instead, and needs the developer's approved FFmpeg (`audio.ffmpeg`). Choose video when a character's sheets keep drifting between frames, or for a motion with many in-betweens. It costs more per accepted strip; dry-run both to compare. See [the video route](https://github.com/clockgrove/assetgrove/blob/main/docs/sheet-import.md#the-video-route).

`render-sprite` draws a `.glb` at the profile's camera into a still or strip, free: [rendered sprites](https://github.com/clockgrove/assetgrove/blob/main/docs/rendered-sprites.md).

### A four-legged 3D character

When the provider's rig or clips fail a four-legged `character-3d` candidate, use the shared rig the package ships. In the target profile's `model3d`, set `rig` to `{ "template": "assetgrove:quadruped-plantigrade", "kind": "quadruped" }` and `gaits.walk` to `"assetgrove:quadruped-plantigrade-walk"`. For an animal that walks on its toes, name `assetgrove:quadruped-digitigrade` and `assetgrove:quadruped-digitigrade-walk` instead. No file is copied. `stage` then makes no provider rig or clip call, and `rig` re-rigs an existing model, free. See [the shipped rigs](https://github.com/clockgrove/assetgrove/blob/main/rig/README.md).

### After a pick

- `review` and `card edit` ask no confirmation. An agent may add a comment or reply with `review`, and edit a card's person fields with `card edit`, when the person asks. Never run `review --reject` or `review --placeholder` unless the person tells you to.
- `card describe <address> --propose` writes a suggestion without changing the card; check its `--dry-run` forecast first. Give the person the proposal path. They apply it with `card accept <proposal> --field description` and/or `--field labels`.
- Every asset has a storage level, public < private < local, never looser than its origin's terms allow. `storage set`, `storage push` and `storage fetch` change it and move private media. See [docs/storage.md](https://github.com/clockgrove/assetgrove/blob/main/docs/storage.md).

## Batch picks

When several runs wait for a pick, send the person each run's contact sheet and ask for every choice in one reply. Then call `pick_batch` once with every entry, `{run, candidate?, target?, profile?}`. The person confirms the one form. Never answer it yourself; only a `pick` delegation does, with every entry naming its `candidate`.

- An entry whose candidate exactly matches a tracked version fails the batch: that run must be picked alone, where a person chooses the duplicate outcome.
- A failing entry writes nothing for the whole batch. Fix it and call again.
- A validator that rejects an entry exits 6 `validator_rejected` after every entry is written.
- When a write fails after shared `atlas-pack` pages were written, `unwrittenInAtlas` lists the entries to pick again.

## Commands

[The command reference](references/commands.md) lists every command with its options and MCP tool. Staging commands write under `.assetgrove/` in the working directory by default.

Only these write into the target: `init`, `bible preset`, `migrate`, `pick`, `pick --batch`, `write-families`, `review`, `approve`, `card edit`, `card accept`, `library adopt`, `library rebuild`, `library labels` (with `--apply`), `storage set`, `storage fetch`, and `mcp` through the tools that serve them. `pick` of a turnaround run writes beside the bible.

## Hand-off

The target profile's `handoff` lists presets, applied in order at `pick` and `write-families`. Core's are `manifest` (default), `atlas-json`, `aseprite-json`, `atlas-pack`, `unity` and `tiled`; packs add their own. See [docs/handoff.md](https://github.com/clockgrove/assetgrove/blob/main/docs/handoff.md).

- A `unity` or `tiled` hand-off whose file the developer changed in a part the preset owns exits 6 `handoff_check_failed` with a `conflict:` problem. Tell the person which part, and let them choose.
- `atlas check` re-reads every committed `atlas-pack` atlas offline, so a game's CI can run it.
- For a Three.js game, follow [docs/threejs.md](https://github.com/clockgrove/assetgrove/blob/main/docs/threejs.md) to put a picked 3D model in a scene: its files, units, clip names and loop flags. Ask the person before adding a file or a dependency to their game.
- Every library write rewrites the credits report, `credits.report.json` and `credits.report.md` at the library root. `library check` reports a stale one (`credits_stale`).

## Sound

The audio kinds are `sfx`, `ambience` and `music`. Each is staged as a WAV master and checked for loudness, true peak and, where its spec declares a loop, its loop points. The profile's `audio.loudness` has no default: audio kinds are refused at plan until the person sets it (`init`'s `audioQuestions` ask for it). The `audio` role's routes call Stability (`STABILITY_API_KEY`) and ElevenLabs (`ELEVENLABS_API_KEY`; a free account tier is refused). With both configured, the person sets `roles.audio`. `stage-source` makes a sound the developer has (WAV, Ogg or M4A) a master with no model call. See [docs/audio.md](https://github.com/clockgrove/assetgrove/blob/main/docs/audio.md) and the [audio routes](https://github.com/clockgrove/assetgrove/blob/main/docs/settings.md#audio-routes).

## Exit codes

| Exit | Meaning                 | Codes                                                                                                                                                                                                                                                                                                                                                                                              |
| ---- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | success                 |                                                                                                                                                                                                                                                                                                                                                                                                    |
| 1    | internal error          | `internal_error`                                                                                                                                                                                                                                                                                                                                                                                   |
| 2    | invalid input           | `invalid_input`, `not_ready`, `settings_invalid`, `key_tracked`, `git_required`, `lfs_required`, `format_unsupported`, `extension_unavailable`, `extension_refused`, `extension_conflict`, `route_unavailable`, `embedder_changed`, `plan_changed`, `run_in_progress`, `command_refused`, `asset_id_reserved`, `asset_conflict`, `version_exists`, `version_changed`, `card_field_owned`, `provenance_mismatch`, `restricted_media_public`, `storage_level_looser`, `storage_unset`, `storage_failed`, `storage_path_unsafe` |
| 3    | spend refused           | `cap_refused`, `provider_limit_undeclared`, `provider_limit_mismatch`, `spend_hold`                                                                                                                                                                                                                                                                                                                |
| 4    | provider error          | `provider_error`, `install_failed`                                                                                                                                                                                                                                                                                                                                                                 |
| 5    | QA found nothing        | `qa_found_nothing`                                                                                                                                                                                                                                                                                                                                                                                 |
| 6    | written output rejected | `validator_rejected`, `handoff_check_failed`, `library_check_failed`, `storage_checksum`, `storage_missing`                                                                                                                                                                                                                                                                                                                             |
| 7    | licence refused         | `license_refused`                                                                                                                                                                                                                                                                                                                                                                                  |
| 8    | a person must confirm   | `confirmation_required`, `confirmation_declined`                                                                                                                                                                                                                                                                                                                                                   |
| 9    | prompt refused          | `prompt_refused`                                                                                                                                                                                                                                                                                                                                                                                   |

Decide on the exit and `error.code`, never on the message.

- 1: also `identity-check` when a record disagrees or could not be checked (no `error`).
- 3: the run's cap or a spend limit across runs, also when a dry-run forecast is over either.
- 4: a missing key where a call needs one (`VERCEL_AI_GATEWAY_API_KEY`, or `TRIPO_API_KEY` for a 3D stage), or every candidate failed to generate.
- 5: no candidate passed, or a check failed.
- 6: a hand-off preset's check or the target's validator rejected what was written; `error.problems` lists each problem. Or `library check` found records that disagree. Or a stored file's bytes are wrong or missing.
- 7: the provider's output grant, or a third-party origin's terms, do not allow the output. Nothing is written.
- 9: the prompt text names a blocklisted artist, studio, game, character or person, or the prompt-policy model check refused it (`error.policy`). A blocklist refusal spends nothing. A model-check refusal spends only that check. Describe the look in plain visual words. A borderline answer exits 8 with confirmation kind `policy`, which only a person clears. See [prompt policy](https://github.com/clockgrove/assetgrove/blob/main/docs/prompt-policy.md).

A model-backed QA check (a vision verdict, identity flicker, holes, look-dev markings) filters only where it is measured stable on the run's model. Otherwise its reasons are advisory: marked `shadow` and never the cause of a filtered candidate or an exit 5. The run's `filtering: [{check, state, cause?}]` says which: `state` is `filtering` or `advisory`, and `cause` is `no-entry` or `model-differs`.

## Environment

- `VERCEL_AI_GATEWAY_API_KEY`: the Vercel AI Gateway key. Not needed for `--dry-run` or `--provider-script`.
- `TRIPO_API_KEY`: the Tripo key, for the 3D calls of a `character-3d` or `prop-3d` stage.
- `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `STABILITY_API_KEY`, `ELEVENLABS_API_KEY`: the direct adapters' keys, read when the settings configure that provider. A provider's `keyEnv` renames its variable.
- Keys come from the environment only, in the server's env, never the agent's shell. The per-harness recipe is `docs/keys.md` in the repository.
- `--provider-script <module>` answers every model call from a module whose default export is `{ image, vision }`. Its calls cost nothing and the ledger does not count them; `--cap` still applies.
- Caps come from the developer settings: `caps.runUsd`, `caps.dailyUsd` (last 24 hours) and `caps.workItemUsd`. `--cap`, a run options file's `capUsd` and a command's own lower default may only lower the run cap; `capSource` names which applied. A profile's `spend.dailyLimitUsd` and `spend.workItemLimitUsd` lower the other two.
- Every paid call is recorded in `<stateDir>/spend.jsonl`. A call that would cross a cap exits 3. `--dry-run` shows the spend left under each.
- A paid call to a provider whose settings entry declares no `limit` exits 3 `provider_limit_undeclared`. `spend check` compares declared limits with the provider's balance; `settings check` validates the settings.
- Name the work item with `--work-item` or `ASSETGROVE_WORK_ITEM`. Without one, only the daily cap applies.

## Network

| Host                                                                         | Reached by                                                                                                                       |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `ai-gateway.vercel.sh`                                                       | Paid commands (those `estimate` takes) whose routes are on the gateway. A `baseURL` on the gateway entry in the settings moves it. |
| `api.openai.com`, `api.anthropic.com`, `api.stability.ai`, `api.elevenlabs.io` | Only operations the settings route to that adapter.                                                                              |
| `api.tripo3d.ai`, and the download URL each Tripo task returns               | `stage` of a `character-3d` or `prop-3d` spec.                                                                                   |
| Each configured gateway or Tripo provider with a key                         | `spend check` and `settings check`, to read the balance. Free.                                                                   |
| `api.elevenlabs.io` (`GET /v1/user/subscription`)                            | When that provider is configured: `doctor`, the plan step of a request with a job routed to it (`--dry-run` too), and each call. |
| Each provider with a pending cost lookup (gateway, Tripo)                    | `spend reconcile`, and the start of each paid run. Free.                                                                         |
| The store `storage.store` names (Git)                                        | `storage push` and `storage fetch`.                                                                                              |
| The hosts a pack's setup names                                               | `extensions setup`.                                                                                                              |
| The download origin of each listed pack's setup (`HEAD`, such as `huggingface.co`, `github.com`) | `doctor` without `--offline`, when a listed pack declares them. Free. |

Nothing else reaches a host. `--provider-script` reaches none. `pick` and `write-families` run the target's validator command locally.

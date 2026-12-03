---
name: assetgrove
description: Load when you need the Assetgrove CLI to plan, generate, import, check or transform game art within a cost cap and stage the results, with QA and provenance, for a human to pick. Lists every command with its options, what it spends and whether it writes into the target, plus the exit codes, environment, network hosts and the steps only a person takes.
---

# Assetgrove

Assetgrove generates game assets through generation models and stages the ones that pass QA, with provenance, for a human to review. It also imports contact sheets, checks animation and identity, and transforms images locally.

Run it as `npx @clockgrove/assetgrove@<version> <command>`, or as `assetgrove` (`pnpm exec assetgrove`) when the game pins it as a dev dependency.

## Contract

- Pass `--json` to every command except `mcp`. Stdout is exactly one JSON document with `ok`, `exitCode`, `command` and, on refusal, `error: { code, message }`. A spend-limit refusal also carries `error.limit`.
- Logs go to stderr. It prompts only when stdin and stderr are a terminal; an agent's shell is not one, so a command that needs a person's confirmation exits 8.
- `assetgrove --help` lists the commands; `assetgrove <command> --help` prints one command's usage. With `--json`, help is a JSON document whose `usage` field holds the text. `--version` prints the version as plain text.

## The rule

**Agents may plan, apply authorized generation plans, stage candidates, generate and import sheets, check animation and identity, fix frames and run local operations, dry-running paid commands first to check cost. Agents never run `pick` or `card accept`, never confirm a grouping, never run `write-families` and never approve. A human picks, and Assetgrove never marks anything approved.** Report the run or import directory and the candidate IDs to the human instead. The one pick an agent starts is a batch pick (`pick --batch`, tool `pick_batch`): see [Batch picks](#batch-picks).

Only a person:

- runs `pick`, `card accept` and `write-families`;
- sets a grouping's `status` to `confirmed`;
- confirms spend, a pick or a write, or runs `assetgrove confirm` (a person confirms; headless settings are the operator's, never an agent's);
- fixes an identity record that `identity-check` reports as disagreeing;
- raises a spend limit. Never raise one yourself; ask the human.

## Search

`find`, `search index` and `search status` need the optional `@clockgrove/assetgrove-search` package, listed by a person under `extensions` in the developer settings; until then help and the tool list leave them out and a call exits 2 `extension_unavailable`. `assetgrove extensions setup <name>` runs a pack's own setup, such as the search model download. That package ships its own `assetgrove-search` skill, which covers them, the tree's search paths and set outliers: [assetgrove-search](https://github.com/clockgrove/assetgrove/tree/main/packages/assetgrove-search/skills/assetgrove-search/SKILL.md). The optional Godot pack, `@clockgrove/assetgrove-godot`, adds the hand-off presets `godot:sprite-frames`, `godot:tile-set` (a `tiles:terrain` asset as a Godot TileSet) and `godot:gltf` (a `character-3d` asset or any `.glb`, imported and checked), built by a pinned headless Godot; its `assetgrove-godot` skill covers it: [assetgrove-godot](https://github.com/clockgrove/assetgrove/tree/main/packages/assetgrove-godot/skills/assetgrove-godot/SKILL.md).

## Suggested flow

`--bible` is the target's `BIBLE.md` (`.assetgrove/art-direction/BIBLE.md`), the one style bible every command reads. `stage`, `generate-sheet`, `import` and `look-dev` also need reference images of the subject (positive anchors naming its `subject`, or its identity lock) and, for 2D, a `perspective` sample; a bible straight from `init` has neither, so use `plan` and `apply` until the person adds them.

1. `stage --dry-run --json` to check the planned calls and the cost forecast.
2. `stage --json` to generate and stage candidates. A paid run exits 8 `confirmation_required` until a person confirms its spend (`assetgrove confirm <id>` at a terminal); give the person the id and run it again once they have.
3. Hand the run directory and candidate IDs to the human.

To make a subject's references from photos, run `turnaround --dry-run --json` with `--subject` and each `--photo`, then `turnaround --json` once the person confirms the spend. Show the person `contact.png` in the run directory; they `pick --run <run> --candidate <id>` (no `--target`; it needs a person even under headless settings), which writes the views and the subject's identity lock into the bible. Later `stage`, `generate-sheet` and `plan` of that subject send the views as references; `import` and `generate-sheet` of a sheet, `apply` of a character plan, `look-dev`, `audit` and `identity-eval` score against the lock (a 2D `stage` does not), and a `character-3d` `stage` reads them as its approved turnaround and scores against the lock. Photos, which may be scene photos, are read where they are and go only to the turnaround route's provider; what a photo shows is the person's responsibility, since the prompt policy cannot judge an image. See [turnaround](https://github.com/clockgrove/assetgrove/blob/main/docs/turnaround.md).

For a game whose 2D art is rendered from 3D models, `render-sprite` draws a 3D `.glb` at the camera the target profile declares (parallel projection, a scale in pixels per unit, a fixed light) into a still or a clip strip, styled by the profile, with the ground point's pixel recorded; it calls no model and spends nothing, and `pick` hands the result off like any staged candidate: [rendered sprites](https://github.com/clockgrove/assetgrove/blob/main/docs/rendered-sprites.md).

Once a person has picked, they review with `review`, approve with `approve` (never under headless settings), adopt hand edits with `library adopt` and edit cards with `card edit`; agents run none of the confirmed ones.

Every asset has a storage level, public < private < local, never looser than its third-party origin's terms allow. A private or local asset's media is kept out of Git by a managed `.gitignore` block and its checksums stay in the card; `storage set`, `storage push` and `storage fetch` change the level and move private media to and from the store the settings name. Hand-off and `storage fetch` refuse to write restricted media into a repository the settings call public, and `storage push` refuses a public store. See [docs/storage.md](https://github.com/clockgrove/assetgrove/blob/main/docs/storage.md).

To suggest metadata without changing a card, use `card describe <address> --propose` after checking its `--dry-run` forecast. Give the resulting proposal path and suggested fields to the person. They apply a description, vocabulary labels or both with `card accept <proposal> --field description` and/or `--field labels`, through human confirmation. Unselected fields keep their values; conflicting edits, stale media and labels outside the current vocabulary are refused.

To set up a target repository, run `init`, then walk the person through the steps it returns: the key recipe for their harness, `settings_change` for the caps and the provider limit (the person confirms it), and `spend check`. Draft the bible with them from its `bibleQuestions`, and show them `providers`, where each route sends data. Then `bible describe` the bible before writing a brief, then `plan`, show the plan to the human, and `apply` it once they approve. See [generation knobs](https://github.com/clockgrove/assetgrove/blob/main/docs/generation-knobs.md) for the brief, run settings and target template formats.

## Batch picks

When several runs wait for a pick, send the person each run's contact sheet and ask for their choices in one reply. Then call `pick_batch` once with every entry, `{run, candidate?, target?}`. The person confirms the one form with one tap. You never answer it and never confirm for the person; headless settings are the operator's. A failing entry writes nothing for the whole batch, so fix it and call again. Every other pick stays a person's.

## Commands

Every command, with its options and the MCP tool that serves it, is in [the command reference](references/commands.md). Paid commands reserve every call against the run's cap (see [Environment](#environment)) and against the spend ledger (see [Environment](#environment)). Commands that stage write under `.assetgrove/` in the working directory by default; only `init`, `bible preset`, `migrate`, `pick` and `write-families` write into the target (`pick` of a turnaround run writes beside the bible).

## Hand-off presets

The target profile's `handoff` lists presets: `manifest` (default), `atlas-json` and `aseprite-json` (sprite-atlas JSON beside a strip, with `options.shape` `hash` or `array`). See [docs/handoff.md](https://github.com/clockgrove/assetgrove/blob/main/docs/handoff.md).

## Exit codes

| Exit | Meaning                 | Codes                                                                                                                                                                                                                                                                                                                                                                                              |
| ---- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | success                 |                                                                                                                                                                                                                                                                                                                                                                                                    |
| 1    | internal error          | `internal_error`                                                                                                                                                                                                                                                                                                                                                                                   |
| 2    | invalid input           | `invalid_input`, `settings_invalid`, `key_tracked`, `git_required`, `lfs_required`, `format_unsupported`, `extension_unavailable`, `extension_refused`, `extension_conflict`, `route_unavailable`, `embedder_changed`, `plan_changed`, `run_in_progress`, `command_refused`, `asset_id_reserved`, `asset_conflict`, `version_exists`, `version_changed`, `card_field_owned`, `provenance_mismatch`, `restricted_media_public`, `storage_level_looser`, `storage_unset`, `storage_failed`, `storage_path_unsafe` |
| 3    | spend refused           | `cap_refused`, `provider_limit_undeclared`, `provider_limit_mismatch`, `spend_hold`                                                                                                                                                                                                                                                                                                                |
| 4    | provider error          | `provider_error`                                                                                                                                                                                                                                                                                                                                                                                   |
| 5    | QA found nothing        | `qa_found_nothing`                                                                                                                                                                                                                                                                                                                                                                                 |
| 6    | written output rejected | `validator_rejected`, `handoff_check_failed`, `library_check_failed`, `storage_checksum`, `storage_missing`                                                                                                                                                                                                                                                                                                                             |
| 7    | licence refused         | `license_refused`                                                                                                                                                                                                                                                                                                                                                                                  |
| 8    | a person must confirm   | `confirmation_required`, `confirmation_declined`                                                                                                                                                                                                                                                                                                                                                   |
| 9    | prompt refused          | `prompt_refused`                                                                                                                                                                                                                                                                                                                                                                                   |

Decide on the exit and `error.code`, never on the message. What the commands return today:

- 1: an unexpected internal error; also `identity-check` when a record disagrees or could not be checked (no `error`).
- 2: invalid input, including an unknown option. `asset_id_reserved`: the asset id is `index`, `log` or a view name (`by-kind`, `by-subject`, `by-tag`, `stale`, `runs`, `find`, `like`, `where`). `asset_conflict`: the asset id is already carded at another path in the library. `version_exists`: the picked bytes are an older version of the asset, or an adopted file is the current version's bytes. `version_changed`: the asset's current version is no longer the one the pick confirmed replacing. `card_field_owned`: a card edit named a machine field. `provenance_mismatch`: a provenance file named with media (`lod`, `rig`, `look-dev`, `fix-frame`) is not that media's record; the message names both files. `restricted_media_public`: a hand-off or `storage fetch` would write a private or local asset's media into a repository the settings call public, or `storage push` named a store the settings call public or one of the target's remotes. `storage_path_unsafe`: a card's `storage.files` path leaves the library. `storage_level_looser`: `storage set` named a level looser than the asset's. `storage_unset`: no `storage.store` in the settings. `storage_failed`: a git step against the store failed.
- 3: the run's cap or a spend limit across runs (also a dry-run forecast over either).
- 4: no `AI_GATEWAY_API_KEY` where a gateway call is needed, no `TRIPO_API_KEY` for a `character-3d` or `prop-3d` stage, or every candidate failed to generate.
- 5: no candidate passed, or a check failed (`animation-qa`, `materials`, `rig`, `lod`, `look-dev`, a generated sheet with the wrong number of figures).
- 6: a hand-off preset's check found problems in what `pick` or `write-families` wrote (`handoff_check_failed`, listed in `error.problems`; the validator did not run), or the target's validator rejected it (`validator_rejected`); `library check` found records and projections that disagree (`library_check_failed`, listed in `error.problems` as `{file, code}`); `storage fetch` or `storage push` found a store copy or a local file whose bytes differ from the card (`storage_checksum`) or a file that is not there (`storage_missing`).
- 7: the provider's output grant does not let the target declare the output; nothing written.
- 9: the prompt policy refused the request's prompt text (spec, brief, bible, template, a saved plan's prompts) or a final prompt before an image or model call because it names an artist, studio, game, character or person on the blocklist (`prompt_refused`, with `error.policy`: `match` `{term, kind}`, `blocklistSha256`, `textSha256`, `allowedBy`); nothing was called or spent. Or the run's first call, the prompt-policy model check (one `prompt-policy` job in every plan with prompt text), gave a probability at or above its route's `refuseAt` (0.8 on the default route; `error.policy` has `model`, `probability` and `checks`, each model answer with the one that `decided`, no `match`); nothing else was called. A phrase such as "in the style of" or a name that is also an ordinary word refuses nothing by itself: the plan step and `--dry-run` list it in `promptPolicy.hits`, and the model check decides it from the labelled parts and the words around it. Describe the look in plain visual words; a settings `promptPolicy.allow` term clears a blocklist term that is not a name, never the model check. An answer from the route's `confirmAt` (0.5 on the default route) up to `refuseAt` is borderline: exit 8 `confirmation_required` with confirmation kind `policy`, which only a person clears (`assetgrove confirm <id>`; headless settings do not), and the rerun goes on. The check fails closed: exit 4 when its call fails, exit 2 `route_unavailable` when nothing serves the decisions role or the route has no recorded cut.

A model-backed QA check (a vision verdict, identity flicker, holes, look-dev markings) filters only where it is measured stable on the run's model. Otherwise its reasons are advisory: marked `shadow`, shown as "not filtered", never the cause of a filtered candidate or an exit 5. `filtering: [{check, state, cause?}]` in the run (and in the `animation-qa` report) says which: `state` is `filtering` or `advisory`, `cause` is `no-entry` (never measured) or `model-differs` (measured only on another model). A non-default model turns filtering off for those checks. At 0.1 every model-backed check is advisory.

## Environment

- `AI_GATEWAY_API_KEY`: the Vercel AI Gateway key, from the environment only. Not needed for `--dry-run` or `--provider-script`.
- The key stays in the server's env, never the agent's shell. The per-harness key recipe is `docs/keys.md` in the repository.
- `TRIPO_API_KEY`: the Tripo key, from the environment only, for the 3D calls of a `character-3d` or `prop-3d` stage.
- `--provider-script <module>` answers every model call from a module whose default export is `{ image, vision }`. Its calls cost nothing and the ledger neither counts nor refuses them; `--cap` still applies.
- The developer settings set the caps: `caps.runUsd` (`--cap`, a run options file's `capUsd` and a command's own lower default may only lower it; the lowest applies and is reported as `capSource`: `settings`, `flag`, `runOptions` or `command`; only a person raises it), `caps.dailyUsd` (last 24 hours) and `caps.workItemUsd`, $5, $10 and $5 by default. Every paid call is recorded in the ledger `<stateDir>/spend.jsonl`, and a call that would cross a cap is refused with exit 3. A target profile's `spend.dailyLimitUsd` and `spend.workItemLimitUsd` lower the daily and work-item caps. `--dry-run` shows the spend left under each.
- A paid call to a provider whose settings entry declares no `limit` is refused with exit 3 (`provider_limit_undeclared`). `spend check` compares declared limits with the provider's balance; `settings check` validates the settings.
- Name the work item with `--work-item` or `ASSETGROVE_WORK_ITEM`. With no work item, only the daily cap applies.

## Network

- The Vercel AI Gateway at `ai-gateway.vercel.sh` (HTTPS), for `plan` with a key, `apply`, the `mcp` tools `plan` and `apply`, `materials`, `stage`, `look-dev`, `import` (unless `--no-propose` and no identity scoring), `generate-sheet`, `identity-eval`, `identity-check`, `animation-qa` (unless `--no-vision`) and `fix-frame`. A `baseURL` on the gateway entry in the developer settings moves them.
- Tripo at `api.tripo3d.ai` (HTTPS), plus the model download URL each finished Tripo task returns, only for `stage` with a `character-3d` or `prop-3d` spec.
- `spend check` and `settings check` read the balance from each configured gateway or Tripo provider whose key is set; they spend nothing.
- Nothing is reached with `--dry-run` or `--provider-script`. `bible`, `pick`, `rig`, `lod`, `write-families`, `op`, `recipe` and `ops` reach no host; `pick` and `write-families` run the target profile's validator command locally.

# Pick, approve, review and hand off

Read this to record a person's choice, approve, comment on or hand-edit an asset, change its card, or get it into an engine. Show the candidates first, as [the skill](../SKILL.md#show-before-you-ask) says. Options as `--help` prints them; the "MCP tool" line gives the tool and its arguments.

## Contents

- [Before you ask for a choice](#before-you-ask-for-a-choice)
- [Recommend one](#recommend-one)
- [What "in the game" means](#what-in-the-game-means)
- [Pick, then approve](#pick-then-approve)
- [Several runs at once](#several-runs-at-once)
- [Into the engine](#into-the-engine)
- [After a pick](#after-a-pick)
- [Commands](#commands): [`pick`](#pick), [`pick --batch`](#pick---batch), [`approve`](#approve), [`review`](#review), [`library adopt`](#library-adopt), [`card edit`](#card-edit), [`card describe`](#card-describe), [`card accept`](#card-accept)

## Before you ask for a choice

Check that a pick can go through, so their yes isn't wasted:

- **It hasn't been picked already.** `runs show <run id>` (the bare `r-…` id, not a path) returns a large document: read `record.picked`, which names the candidate, when and into which folder, and is absent when nothing was picked. If its files aren't in this game, the folder was copied or the pick went elsewhere: tell the person, and that picking again writes it here.
- **The checks it passed** are in the same document, under `record.candidates[].reasons`. Report those rather than saying it wasn't checked.
- **Git LFS covers the file.** `git check-attr filter -- <path the profile's layout.media gives>` must say `lfs`. If not, `pick` exits 2 `lfs_required`. `init --directory <project> --git-only` adds only the missing lines, and `--preview` with it lists them first.
- **The hand-off can run.** Every preset in the profile's `handoff` must be loaded: compare with `extensions`.

## Recommend one

- **Open each candidate at full size,** not only the contact sheet, and look at its edges, corners and background for specks, gaps and stray marks.
- **Name the flaws you can see in the one you recommend,** and offer the fix or another try. Don't call edges clean until you have looked.
- **Compare like with like.** A check recorded for one candidate and not the other says nothing about the other: it isn't a win for either.
- **Say what follows their choice:** a separate confirmation, a form or a command for their terminal, before anything is written.

## What "in the game" means

Tell them before they choose. `pick` writes the file where the profile's `layout.media` says (such as `assets/source/fern/idle.png`), with its manifest and record beside it or where `layout` puts them. The engine then needs:

| Engine | A picture, sound or `.glb` | More with a preset |
| --- | --- | --- |
| Godot | Imported when the editor next opens, or by [Godot's headless import](https://github.com/clockgrove/assetgrove/blob/main/docs/quick-start.md#7-open-it-in-godot-and-commit) | The `godot` pack makes SpriteFrames, TileSets and looping or grouped sounds; a single picture or one-shot sound doesn't need it |
| Unity | In `Assets`; a `.glb` needs glTFast | `unity` sets up sprites |
| Tiled | | `tiled` writes the tileset |
| Three.js | Loaded by the game's code | [The guide](https://github.com/clockgrove/assetgrove/blob/main/docs/threejs.md) |

A file in the project still isn't on screen: a scene or a line of code has to use it. Say so, and offer to do it.

## Pick, then approve

Picking chooses an option and writes it into the game. Approving says it is done. The MCP form's `final`, on by default, does both, so one form is enough. For a pick left not final, or one made with `confirm`, call `approve`, which the person confirms too.

Before asking, `pick` checks the profile's hand-off, packs, settings and target. If a later step fails after they answered, their choice is saved: fix the cause and repeat the same call, and it won't ask again unless something changed.

## Several runs at once

Show every run's `previews` and ask for every choice in one reply. Then call `pick_batch` once with an entry for each, `{run, candidate?, target?, profile?}`, for one form.

- A failing check writes nothing for the whole batch and names the `entry`; fix it and retry.
- An entry whose candidate exactly matches a tracked version fails the batch: pick that run alone, where the person chooses what to do with the duplicate.
- A validator that rejects an entry exits 6 `validator_rejected` after every entry is written.
- When a write fails after shared `atlas-pack` pages were written, `unwrittenInAtlas` lists the entries to pick again.

## Into the engine

The profile's `handoff` lists presets, applied in order at `pick` and `write-families`. Core has `manifest` (the default), `atlas-json`, `aseprite-json`, `atlas-pack`, `unity` and `tiled`; packs add their own, such as the Godot pack's. See [hand-off](https://github.com/clockgrove/assetgrove/blob/main/docs/handoff.md).

- When the person edited a part of a `unity` or `tiled` file that the preset owns, the hand-off exits 6 `handoff_check_failed` with a `conflict:` problem. Tell them which part; they choose which to keep.
- For Three.js, follow [the guide](https://github.com/clockgrove/assetgrove/blob/main/docs/threejs.md). Ask before adding a file or a dependency to their game.

## After a pick

- `review` and `card edit` ask nobody. Comment, reply or edit a card's person fields when asked. Reject or mark a placeholder only when told to: both are a person's verdict.
- To suggest a card's text, forecast `card describe <address> --propose`, run it after their yes, and give them the proposal's path. They apply it with `card accept`.
- Every library write rewrites the credits report (`credits.report.json`, `credits.report.md`) at the library root. `library check` reports a stale one (`credits_stale`).
- A new version of a picked asset comes from `request-change` ([images.md](images.md)) or, for a hand edit, `library adopt`.

## Commands

### `pick`

```text
pick --run <run directory> --target <target directory> [--candidate <id>] [--profile <profile.json>] [--duplicate <existing-version|keep-separate|exit>] [--existing-version <assetId>@<version>] [--labels <labels.json>] [--json]
pick --run <puppet run> --target <new folder> [--candidate c1] [--accept-fault <name> ...] [--json]
pick --run <turnaround run> [--candidate <id>] [--json]
```

Writes the candidate and its manifest into the target, review pending, then runs the target's validator. Only a person confirms it, unless `pick` is delegated. Free.

- **Confirmation.** Headless settings and a `pick` delegation must name `--candidate` (exit 2 without one). Otherwise a record, an MCP form or the TTY answers, or it exits 8.
- **Final.** An MCP form's `final` (default on) also approves the written version: one form per keep. Off: not final, review stays pending, and `approve` approves it later. A turnaround pick and a `--duplicate existing-version` selection are never final.
- **Validator.** It needs its command hash approved (`commands.approved` or `<configDir>/approvals/<hash>.json`), else pick asks or exits 8 before writing. A rejection exits 6.
- **Licence.** An output the target's licence or a third-party origin's terms do not allow exits 7 before writing.
- **Duplicates.** A candidate whose bytes match a tracked version exits 2 with `outcome` `decision-required` and `duplicates`. `--duplicate existing-version` (with `--existing-version`) returns that reference, `keep-separate` admits it separately, `exit` writes nothing. The first two need a person. For a layered scene, inspect review.png and repeat `--accept-fault <name>` for each kind with `--duplicate keep-separate`.
- **Labels.** `--labels` confirms a generated tile sheet's labels (`c<n>-<kind>/labels.json`, maybe corrected); only a person does.
- **Profile.** When the target's profile differs from the stage-time one only in hand-off fields, pick uses it; any other difference exits 2 `plan_changed`.
- **Turnaround.** A turnaround run needs no `--target`; pick writes its views and the subject's identity lock into the bible, confirmed only by a person; never final.

See [library](https://github.com/clockgrove/assetgrove/blob/main/docs/library.md).

A puppet pick writes the browser bundle after review. Only a person can accept faults, each by name.

MCP tool: `pick`, arguments `acceptFault`, `run`, `candidate`, `target`, `profile`, `duplicate`, `existingVersion`, `labels`.

### `pick --batch`

```text
pick --batch <file.json> [--accept-fault <name> ...] [--json]
```

Picks a candidate of each of several runs. Only a person confirms the list, once, unless `pick` is delegated; the file lists `{run, candidate?, target?, profile?}` in JSON, each under pick's rules, with `final` applying per written entry. The form lists each entry's subject, run, candidate and any identity lock it approves; changed bytes or list exit 2 `plan_changed`. Headless settings answer only where they would per pick. `entry` names a failing entry; `entries` lists outcomes in order. See [Several runs at once](#several-runs-at-once).

For a [layered scene](images.md#layer-scene), show the person the reconstruction, cutouts and masks. Pick stops on unaccepted faults. Only the person can accept them, once per kind across the batch, for example `--accept-fault piece --accept-fault mirror`. Headless settings and delegation cannot accept them.

MCP tool: `pick_batch`, arguments `entries`, `acceptFault`.

### `approve`

```text
approve <address> [--version <n|sha256>] [--json]
```

Approves a version not picked as final, or an older one. A person confirms it as a pick; headless settings exit 8, writing nothing. The digest covers the review record's head: a new annotation asks again. Sets the card's state to approved; the manifest's review stays pending. Only a person confirms it.

MCP tool: `approve`, arguments `address`, `version`.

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

### `library adopt`

```text
library adopt (<address> | --asset <id>) --original <file> [--target <dir>] [--profile <profile.json>] [--bible <BIBLE.md>] [--json]
```

Hands off a person's edit of a picked asset's file as its next version. `--original` is the version the card locks (its sha256 must equal `lock.sha256`). Only a person confirms it.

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

Applies the named fields of a `card describe` proposal. A person confirms it as a pick, never headless settings. A stale source, a selected field edited since the proposal, or a label outside the vocabulary refuses the write. Free. Only a person confirms it.

MCP tool: `card_accept`, arguments `proposal`, `field`.

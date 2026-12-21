---
name: assetgrove
description: Makes, imports and checks game assets for a game project with the Assetgrove CLI or MCP server, under a spending cap, for a person to pick. Covers sprites and walk cycles, stills and icons, 3D characters and props, sound effects, ambience and music, from a description, from photos or from files the person already has. Use when someone working on a game asks for art, animation, a model or a sound ("I need a walk cycle for my fox", "make some coin sounds", "turn these photos of my dog into a character"), wants a sprite sheet, sound or model they have or bought brought into the game, wants to compare, pick, change, approve or ship assets already made, or asks what an image cost or why it failed. Also use when the project has an .assetgrove folder. Not for images with no game or project behind them, for art drawn directly in code or SVG, or for editing game code that only loads assets.
license: MIT
compatibility: Needs Node 26 or later, Git and Git LFS. Paid steps need network access and a provider key.
metadata:
  version: "1.0.0"
---

# Assetgrove

Assetgrove generates game assets through AI models, or takes in files the person has, and stages the ones that pass its checks. A person picks, and Assetgrove writes the pick into the game with its provenance and cost.

You do the work up to each choice: look, write specs, forecast, run, check, show. The person makes the choices.

## Look first

- **The project has `.assetgrove/profile.json`:** run `status`. It is free, and says where the last session stopped, so never ask the person for a recap. Each of `openRuns` has a `next`: `pick` (show its candidates, step 7 below), `resume` (repeat its request; only missing calls are paid) or `wait`. Each of `holds` has one naming what the person must clear. `lessons` says why earlier candidates were rejected: use it before spending again. Tell the person about `problems`.
- **It does not:** the person is probably new. Follow [the first run](references/first-run.md) from their first message; it covers what to check, say and ask, before anything is installed. Someone who knows Assetgrove needs only [setup.md](references/setup.md).
- **Something is missing or refused:** run `doctor`. While `ready.now` is false, `ready.fixes` lists the steps in order.

## How to call it

Prefer the MCP server when it is connected: only its tools can show the person a form to answer. A tool is its command in snake case (`stage-source` is `stage_source`, `settings change` is `settings_change`, `pick --batch` is `pick_batch`), and an option is camelCase (`--work-item` is `workItem`). Harnesses add their own prefix, such as `mcp__assetgrove__stage`; use the name yours lists. MCP has no dry-run option: call `estimate` with the command and its `args`.

On the command line, run `npx assetgrove <command> --json` (`pnpm exec assetgrove` with pnpm) where the game has it installed, else `npx -y @clockgrove/assetgrove@<version> <command> --json`, with `metadata.version` above unless the person named one. `confirm`, `keys` and `mcp` exist only there.

`assetgrove <command> --help --json` is always exact for the installed version. Trust it over these files.

## Make an asset

1. **Look for something to reuse.** Browse the library with `ls asset://<name>/by-subject/`, `<name>` being the profile's `name`, and any asset search tool you have. Show near matches first: they are free and already match.
2. **Write the spec**, a small JSON file such as `{"kind": "still", "assetId": "fern", "animationFamily": "idle"}`. The [table below](#what-to-read) names the reference for each kind.
3. **Dry-run it.** It is free, needs no key and names most mistakes. `stage` makes most kinds; the reference says when to use `plan` and `apply`, `generate-sheet` or `import` instead.

   ```sh
   assetgrove stage --spec specs/fern.json --bible .assetgrove/art-direction/BIBLE.md --profile .assetgrove/profile.json --dry-run --json
   ```

4. **Tell the person in one line** what they will get and the most it can cost (`forecastUsd`).
5. **Run it for real.** Over MCP, their form is the yes, so don't ask in chat as well. Exit 8 means it still needs them: see [Exit codes](#exit-codes).
6. **Say what came back:** how many passed, why others failed, and what those cost (`unusableSpend`).
7. **Show them every candidate**, as the next section says.
8. **They pick.** Call `pick --run <runDir> --target <game>`; the form, or `confirm`, records their choice. For several runs, show them all, then call `pick_batch` once.
9. **Say what was written and what is next.** A pick with the form's `final` on is approved too. Otherwise its review is pending until they `approve` it.

## Show before you ask

A pick form holds no pictures, and an image in a tool result reaches you, not the person. So before `pick`, put the candidates in front of them in the chat:

1. Send each file in the result's `previews`, in order, with its `caption`, using whatever sends a file or image in your harness. If nothing can, give the full paths and wait until they have looked.
2. With no `previews` in the result, send the run directory's `contact.png`, or the candidate files themselves (`c1.png`). That is normal for a still made from no reference pictures, for imports and for variations.
3. For a run from an earlier session, repeat its exact request: a finished run comes back free with its `previews`. If you can't, send `contact.png` and each `compare-*.png`, `.usdz` and sound from its run directory.
4. Say which candidate you would choose and why, and name any `previewsSkipped`.

Send Assetgrove's own files rather than building a comparison yourself: the form names those files, so the person can match them. A sound's preview is the file to play. On an iPhone, a `.usdz` turns in the chat, and from Files stands in the room at real size.

## What only the person decides

Call the tool, then let them answer. Never answer for them: don't run `confirm`, pipe in a yes or edit the settings.

- **Spending:** it is their money, on their accounts.
- **Picking** (`pick`, and a sheet's `grouping.json` before `write-families`): taste is theirs, and the pick is what ships.
- **Approving** (`approve`, `library adopt`, `card accept`): it puts the asset in the game in their name.
- **Raising a cap or limit, or clearing a hold** (`settings change`): caps exist to bound you. Propose; don't press.
- **Changing the bible or an existing spec:** later assets follow it. Use the `bible` actions and `spec-edit`, which show the change and ask.
- **Rejecting or marking a placeholder** (`review --reject`, `--placeholder`): only when they ask.
- **Sharing or deleting for good** (`storage share`, `storage prune --apply`, `runs remove --apply`): it can't be undone.
- **Keys:** never ask for one in chat, or read or write one.

If their settings hold a `delegation`, your own call answers the scopes it lists (`spend`, `pick`, `command`) and nothing else. Name the `candidate` when you pick, and still show them the previews. See [spending](references/spend.md#delegation).

## What to read

Read the one file for the request. Each holds the steps and its commands' options.

| They ask for | Read |
| --- | --- |
| Setting up, or their first asset, with no `.assetgrove` folder | [first-run.md](references/first-run.md) |
| A picture, icon or scene; a character's reference views from photos; a change to one picked | [images.md](references/images.md) |
| A walk cycle, sprite sheet, missing directions, one bad frame | [animation.md](references/animation.md) |
| A 3D character or prop | [models-3d.md](references/models-3d.md), then [specs-3d.md](references/specs-3d.md) for the spec |
| A sound effect, ambience or music | [sound.md](references/sound.md) |
| A file they have or bought brought into the game | [own-files.md](references/own-files.md) |
| Choosing, approving, commenting on or hand-editing an asset; getting it into Godot, Unity, Tiled or Three.js | [pick-and-review.md](references/pick-and-review.md) |
| What things cost, caps, holds, an old run | [spend.md](references/spend.md) |
| The game's look, a subject's description, a spec field | [style-bible.md](references/style-bible.md) |
| What is in the library, what is stale or inconsistent | [library.md](references/library.md) |
| Keeping media private, freeing disk, sharing a link, archiving runs | [storage.md](references/storage.md) |
| Release files, resizing or converting, store AI disclosure | [deliver.md](references/deliver.md) |
| Keys, settings, packs, the server | [setup.md](references/setup.md) |
| Why it failed, with an error code you don't know | [exit-codes.md](references/exit-codes.md) |
| What is sent where, or a blocked host | [network.md](references/network.md) |
| Anything else, or a command by name | [commands.md](references/commands.md) |

### Where you are running

Also read the file for your session, if one fits: [a Claude cloud session](references/cloud-session.md), [a Codex cloud task that must ask for a yes](references/github-approval.md), or [any task that can see a photo but has no file of it](references/photos-through-github.md).

### Packs

Tile sets, icon families and Godot resources come from packs (`tiles`, `icons`, `godot`), which `extensions add <name>` installs after the person confirms. Each has its own skill, `assetgrove-<name>`; if yours doesn't list it, read it under `node_modules/@clockgrove/assetgrove-<name>/skills/`.

## Exit codes

With `--json`, decide on `exitCode` and `error.code`, never the message text.

| Exit | What to do next |
| --- | --- |
| 0 | Read the result. `running: true` means it is still going: call `runs_result` with its `taskId` until it ends. |
| 1 | Something broke, or `identity-check` found a disagreement. Report it; don't loop. |
| 2 | The request, setup or a file is wrong. Fix what the error names and call again. |
| 3 | A cap, limit or hold stopped the spend. Tell the person which (`error.limit`); offer fewer candidates or a smaller job. |
| 4 | The provider failed or its key is missing. Check `doctor`'s `keySeen`, then repeat the same request once: paid answers are kept. |
| 5 | Nothing passed the checks. Tell them why and what it cost, change the spec or note, and forecast again. |
| 6 | What was written was rejected. Read `error.problems`; on a `conflict:`, the person chooses which edit to keep. |
| 7 | A licence or a supplier's terms forbid it. Say which; don't work around it. |
| 8 | A person must answer. Give them `error.confirmation.confirmCommand` to run in their own terminal (with `npx` in front where the game has Assetgrove installed), then repeat the same call. If they declined, stop. |
| 9 | The prompt names a protected artist, studio, game or character. Describe the look in plain visual words. |

## Gotchas

- **A fresh bible has no reference pictures.** `stage` and `generate-sheet` then pass a dry run and fail in the paid run. Use `plan`, then `apply`, for a first still, or make references first ([images.md](references/images.md#which-command)).
- **Sprite profiles need `animationFamily` in every spec**, even a still's or a sound's, because it names the file. 3D needs a profile with a `model3d` section (`init --profile-preset model-3d`).
- **Repeating a request does not make new candidates.** It returns the same run or replays its paid answers. For another try, change the spec or note, or raise `--round`.
- **A changed input is a new request.** After their yes, editing the spec, bible or candidate count asks again.
- **Picking a character's views rewrites the bible**, so start every run already confirmed together before the first such pick.
- **`shadow` checks are advice.** They never reject a candidate; pass them on as things to look at.
- **Credits are not dollars.** Quote what Assetgrove reports, and call an `estimated` figure an estimate.
- **`unanswered` is not a no.** The form timed out: ask again when they are back. If the result has `formUnshown`, tell them those lines.

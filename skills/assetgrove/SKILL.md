---
name: assetgrove
description: Makes, imports and checks game assets for a game project with the Assetgrove CLI or MCP server, under a spending cap, for a person to pick. Covers sprites and walk cycles, jointed puppets, stills and icons, scenes split into layers, 3D characters and props, sound effects, ambience, music and character voices, from a description, from photos or from files the person already has. Use when someone working on a game asks for art, animation, a model or a sound ("I need a walk cycle for my fox", "make some coin sounds", "turn these photos of my dog into a character"), wants a sprite sheet, sound or model they have or bought brought into the game, wants to compare, pick, change, approve or ship assets already made, or asks what an image cost or why it failed. Also use when the project has an .assetgrove folder. Not for images with no game or project behind them, for art drawn directly in code or SVG, or for editing game code that only loads assets.
license: MIT
compatibility: Needs Node 26 or later, Git and Git LFS. Paid steps need network access and a provider key.
metadata:
  version: "1.8.10"
---

# Assetgrove

Assetgrove generates game assets through AI models, or takes in files the person has, and stages the ones that pass its checks. A person picks, and Assetgrove writes the pick into the game with its provenance and cost.

You do the work up to each choice; the person makes the choices.

## Talking to the person

- Short, plain messages that fit a phone. Say "the second one", "ready to choose from" and "checks", not `c2`, "staged", "QA" or a run id.
- Move their request forward in the first reply: propose something concrete they can say yes to.
- If something can't run, say so in a sentence, with the step that fixes it for them. Say what setup you changed. State only facts you measured.

## Look first

- **The project has `.assetgrove/profile.json`:** run `status`, free. It says where the last session stopped, so don't ask for a recap. Each of `openRuns` has its `previews` and a `next`: `pick` (show its candidates), `resume` (repeat its request; only missing calls are paid), `change-spec` (every candidate failed, and repeating replays them) or `wait`. `pickedRuns` are done. `holds` name what the person must clear, and `lessons` why earlier candidates failed. If it doesn't show work they remember, use `runs list` ([find earlier work](references/spend.md#find-earlier-work)).
- **It does not:** the person is probably new. Follow [the first run](references/first-run.md) from their first message; it has a path for a picture, a file they have, and a character from photos. Someone who knows Assetgrove needs only [setup.md](references/setup.md).
- **Something is missing or refused:** run `doctor`; `ready.fixes` lists the steps.

## How to call it

Prefer the MCP server when connected: only its tools can show the person a form to answer. A tool is its command in snake case (`stage-source` is `stage_source`, `settings change` is `settings_change`, `pick --batch` is `pick_batch`), and an option is camelCase (`--work-item` is `workItem`). Harnesses add a prefix (`mcp__assetgrove__stage`): use the name yours lists. MCP has no dry-run option: call `estimate` with the command and its `args`.

On the command line, run `npx assetgrove <command> --json` (`pnpm exec assetgrove` with pnpm) where the game has it installed, else `npx -y @clockgrove/assetgrove@<version> <command> --json`, with `metadata.version` above unless the person named one. `confirm`, `keys` and `mcp` exist only there.

`assetgrove <command> --help --json` is exact for the installed version. Trust it over these.

## Make an asset

1. **Look for something to reuse** with `ls asset://<name>/by-subject/` (`<name>` is the profile's `name`) and any asset search tool you have. Show near matches first.
2. **Write the spec**, a small JSON file such as `{"kind": "still", "assetId": "fern", "animationFamily": "idle"}`. For a still, put what to show and what to leave out in `description`. It overrides conflicting bible subject details for this picture. Under the palette rule, the palette is a hard limit and wins over the description. Full colour allows other colours. Check the dry run’s list before spending. The [table below](#what-to-read) names the reference for each kind.
3. **Dry-run it.** It is free, needs a declared provider but no key, and names most mistakes. `stage` makes most kinds; the reference says when another command does.

   ```sh
   assetgrove stage --spec specs/fern.json --bible .assetgrove/art-direction/BIBLE.md --profile .assetgrove/profile.json --dry-run --json
   ```

4. **Tell the person in one line** what they will get and the most it can cost (`forecastUsd`).
5. **Run it for real.** Over MCP, their form is the yes, so don't ask in chat as well. Exit 8 means it still needs them: see [Exit codes](#exit-codes).
6. **Say what came back:** how many passed, why others failed, and what those cost (`unusableSpend`).
7. **Show them every candidate**, as the next section says.
8. **They pick.** First [check the pick can go through](references/pick-and-review.md#before-you-ask-for-a-choice) and say what "in the game" will mean. Then call `pick --run <runDir> --target <game>`; the form, or `confirm`, records their choice. For several runs, call `pick_batch` once.
9. **Say what was written and what is next.** A pick with the form's `final` on is approved too. Otherwise its review is pending until they `approve` it.

## Show before you ask

A pick form holds no pictures, and an image in a tool result reaches you, not the person. So before `pick`, look at each yourself, then put them in the chat:

1. Send each file in the result's `previews`, in order, with its `caption`, using whatever sends a file or image in your harness. If nothing can, give the full paths and wait until they have looked.
2. With no `previews` in the result, send the run directory's `contact.png`, or the candidate files themselves (`c1.png`). That is normal for a first still, imports and variations.
3. For an earlier session's run, `status` lists its `previews`.
4. Say [which you would choose and why](references/pick-and-review.md#recommend-one), and name any `previewsSkipped`.

Send Assetgrove's own files, not a comparison you build: the form names them. On an iPhone, a `.usdz` turns in the chat; from Files it stands in the room.

## What only the person decides

Call the tool, then let them answer. Never answer for them: don't run `confirm`, pipe in a yes or edit the settings.

- **Spending:** it is their money, on their accounts.
- **Picking** (`pick`, and a sheet's `grouping.json` before `write-families`): taste is theirs, and the pick is what ships.
- **Approving** (`approve`, `library adopt`, `card accept`): it puts the asset in the game in their name.
- **Raising a cap or limit, or clearing a hold** (`settings change`): caps exist to bound you.
- **Changing the bible or an existing spec:** later assets follow it. The `bible` actions and `spec-edit` show the change and ask.
- **Rejecting or marking a placeholder** (`review --reject`, `--placeholder`): only when they ask.
- **Sharing or deleting for good** (`storage share`, `storage prune --apply`, `runs remove --apply`): it can't be undone.
- **Keys:** never ask for one in chat, or read or write one.

If their settings hold a `delegation`, your own call answers the scopes it lists and nothing else. Name the `candidate`, and still show the previews ([delegation](references/spend.md#delegation)).

## What to read

Read the one file for the request: it has the steps and the commands' options.

| They ask for | Read |
| --- | --- |
| Setting up, or their first asset, with no `.assetgrove` folder | [first-run.md](references/first-run.md) |
| A picture, icon or scene; a character's reference views from photos; a change to one picked | [images.md](references/images.md) |
| A character that moves: which way to animate it | [animation.md](references/animation.md#which-way-to-animate) |
| A jointed side-view figure that walks, runs, sits or works under the game's control, or a whole cast of them | [A jointed puppet](references/animation.md#a-jointed-puppet) |
| A walk cycle, sprite sheet, missing directions, one bad frame | [animation.md](references/animation.md) |
| A painted scene that characters walk behind and in front of | [`layer-scene`](references/images.md#layer-scene) |
| The same scene at night, in rain or in another season | [`vary --versions`](references/images.md#vary) |
| Many props, crops or tiles in one style, with their states | [`generate-pieces`](references/images.md#generate-pieces) |
| A `.glb` they made or bought | `stage-source` with a 3D spec ([own-files.md](references/own-files.md#stage-source)) |
| A 3D character or prop to make | [models-3d.md](references/models-3d.md), then [specs-3d.md](references/specs-3d.md) for the spec |
| A sound effect, ambience, music, a voice or spoken lines, or a mix of them | [sound.md](references/sound.md) |
| Several finished files | Use one `stage_source` list, show the candidates, then one `pick_batch` ([own-files.md](references/own-files.md#stage-it-and-pick-it)) |
| Bringing in a finished strip or grid (`stage-source`), a generated contact sheet (`import`) or another file they have or bought | [own-files.md](references/own-files.md) |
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

`init` installs this skill, `assetgrove-art-direction` for the project bible and `assetgrove-make` for runtime generation in Node. After settings approval, `extensions add <name>` installs the matching `assetgrove-<name>` skill for tiles, icons or godot. If the person confirms in a terminal, repeat the add to finish. Both commands refresh their packaged files under `.agents/skills` and `.claude/skills`, replacing edits.

## Exit codes

With `--json`, decide on `exitCode` and `error.code`, never the message text.

| Exit | What to do next |
| --- | --- |
| 0 | Read the result. `running: true` means it is still going: call `runs_result` with its `taskId` until it ends. |
| 1 | Something broke, or a check disagreed. Report it. |
| 2 | The request, setup or a file is wrong. Fix what the error names and call again. |
| 3 | A cap, limit or hold stopped the spend. Say which (`error.limit`); offer fewer candidates. |
| 4 | The provider failed or its key is missing. Check `doctor`'s `keySeen`, then repeat the request once: paid answers are kept. |
| 5 | Nothing passed the checks. Say why and what it cost, change the spec or note, and forecast again. |
| 6 | What was written was rejected. Read `error.problems`; on a `conflict:`, the person chooses which edit to keep. |
| 7 | A licence or a supplier's terms forbid it. Say which; don't work around it. |
| 8 | A person must answer. Give them `error.confirmation.confirmCommand` exactly as printed, to run in their own terminal from the same folder, then repeat the same call. If they declined, stop. |
| 9 | The prompt names something protected. Describe the look in plain visual words. |

## Gotchas

- **A fresh bible has no reference pictures.** `stage` and `generate-sheet` then refuse, at the dry run too, and name what is missing. Use `plan`, then `apply`, for a first still, or make references first ([images.md](references/images.md#which-command)).
- **Sprite profiles need `animationFamily` in every spec**, even a still's or a sound's, because it names the file. 3D needs a profile with a `model3d` section (`init --profile-preset model-3d`).
- **Repeating a request makes nothing new.** It returns the same run. For another try, change the spec or note, or raise `--round`.
- **A changed input asks again,** even after their yes.
- **Picking a character's views rewrites the bible**, so start every run confirmed with it before that pick.
- **A character, artist or game someone else owns:** say no kindly before any setup, and don't offer a lookalike. Propose something original from what they like about it ([how](references/images.md#a-character-artist-or-game-someone-else-owns)).
- **`shadow` checks are advice.** They never reject a candidate.
- **Credits are not dollars.** Quote what Assetgrove reports.
- **`unanswered` is not a no.** The form timed out: ask again. Pass on any `formUnshown`.

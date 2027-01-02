# Every command, and what they share

Read this to find a command by name, or for the rules all commands share: results, paid runs, image regions and what writes into the game. For one command, `assetgrove <command> --help --json` is shorter and exact for the installed version (`usage` holds the text); `assetgrove --help` lists them all, and `--version` prints the version.

## Contents

- [Find a command](#find-a-command)
- [Results](#results)
- [How paid commands run](#how-paid-commands-run)
- [What writes into the game](#what-writes-into-the-game)
- [Image regions](#image-regions)

## Find a command

Read only the command's section: search its file for the heading, such as "### `fix-frame`".

| File | Commands |
| --- | --- |
| [setup.md](setup.md) | `doctor`, `init`, `keys`, `settings`, `settings change`, `extensions`, `extensions add`, `extensions setup`, `mcp` |
| [images.md](images.md) | `plan`, `apply`, `stage`, `generate-pieces`, `layer-scene`, `vary`, `request-change`, `lineup`, `compare`, `turnaround`, `materials` |
| [animation.md](animation.md) | `puppet`, `puppet-edit`, `generate-sheet`, `write-families`, `animation-qa`, `fix-frame`, `fill-facings` |
| [own-files.md](own-files.md) | `import`, `stage-source`, `render-sprite`, `intake` |
| [models-3d.md](models-3d.md) | `rig`, `lod`, `look-dev` |
| [sound.md](sound.md) | `edit-track`, `scene` |
| [pick-and-review.md](pick-and-review.md) | `pick`, `pick --batch`, `approve`, `review`, `library adopt`, `card edit`, `card describe`, `card accept` |
| [style-bible.md](style-bible.md) | `bible`, `bible check`, `spec-edit`, `look sample`, `look segment`, `identity-check`, `identity-eval` |
| [library.md](library.md) | `ls`, `cat`, `library check`, `library rebuild`, `library labels`, `library stats`, `library worklist`, `library relations`, `library diff`, `library drift`, `library judge-stale`, `audit` |
| [storage.md](storage.md) | `storage set`, `storage push`, `storage fetch`, `storage status`, `storage whoami`, `storage pin`, `storage unpin`, `storage evict`, `storage share`, `storage prune`, `runs push`, `runs fetch`, `runs remove` |
| [deliver.md](deliver.md) | `ops`, `op`, `recipe`, `rendition`, `deliver`, `atlas check`, `disclosure` |
| [spend.md](spend.md) | `estimate`, `spend`, `spend batch`, `spend reconcile`, `confirm`, `status`, `runs list`, `runs show`, `runs declare-grant`, `runs status`, `runs result` |

## Results

- With `--json` (every command but `mcp`), stdout is one JSON document with `ok`, `exitCode`, `command` and, on refusal, `error: { code, message }`. A spend refusal also has `error.limit`. Logs go to stderr.
- Over MCP, a call that asked a person has `form`: `accepted`, `declined`, `cancelled`, `unanswered` (no answer in time; ask again) or `unavailable` (this client shows no forms). `formUnshown` lists lines the form had no room for: tell the person those.
- A command prompts only when stdin and stderr are a terminal, never in your shell. One that needs a person exits 8.
- A check a model makes filters candidates only where it is measured stable on the run's model. Otherwise its reasons are marked `shadow`: advice, never a rejection or an exit 5. The run's `filtering: [{check, state, cause?}]` says which: `state` is `filtering` or `advisory`, `cause` is `no-entry` or `model-differs`.

## How paid commands run

A paid command is one `estimate` takes.

- **Plan step.** `--dry-run`, or `estimate` over MCP, returns the plan: `jobs`, `candidates`, `forecastUsd`, `capUsd`, `capSource`, `paid`, `inputs` hashes, `options`, `digest` and `runDir`. It spends and writes nothing, ledger included. Its only provider call is an ElevenLabs account read, free.
- **Real run.** A person confirms the spend: an MCP form, a terminal prompt, or a stored record that `assetgrove confirm <hex>` writes at `<configDir>/confirmations/<hex>.json`. Headless settings or a [delegation](spend.md#delegation) can answer instead. Otherwise it exits 8 `confirmation_required`.
- **Run directory.** `r-<first 16 digest hex>` under `--runs` (`--out` for `apply`; default `.assetgrove/runs`), with `request.json`, a `lock`, `calls/<callKey>.json` per call, `state.json` and `run.json`. A held lock exits 2 `run_in_progress`.
- **Repeats.** A finished request returns its run (`reused: true`) with no provider call. An interrupted or failed one pays only for calls its journal lacks. `--round` (default 1) is part of the request, so a new round is a new run.
- **Prompts are checked first.** A request with prompt text calls the prompt policy's model check before anything else. It fails closed: exit 4 if that call fails, exit 2 `route_unavailable` if no route serves decisions.
- **Credits.** For a provider that meters in credits, the result has `credits: [{provider, credits, usd, estimated, uncounted?}]`, one entry per basis. `usd` is priced at `usdPerCredit`, or is an estimate from list prices when `estimated`.

Caps are in [spend.md](spend.md#caps-and-limits).

## What writes into the game

Runs, imports and reports go under `.assetgrove/` in the working directory or to `--out`. Only these change the game's own files:

- **Setup:** `init`.
- **Bible and specs:** `bible preset`, `bible anchor add` and `remove`, `bible add-subject`, `bible perspective`, `bible subject`, `bible moods`, `bible content-limits`, `spec-edit`, and `pick` of a turnaround run, which writes beside the bible.
- **Library and hand-off:** `pick`, `pick --batch`, `write-families`, `review`, `approve`, `card edit`, `card accept`, `card describe` without `--propose`, `library adopt`, `library rebuild`, `library labels --apply`.
- **Media storage:** `storage set`, `storage fetch`, `storage evict`.
- **Dependencies:** `extensions add`.

## Image regions

Options that take a source image (`--photo`, `--source` for pictures, `--sheet`, `--first-frame`, `--last-frame`, `--key-pose` and their MCP arguments) also take a part of it: `<file>#xywh=<x>,<y>,<w>,<h>` (pixels or `percent:…`), `<file>#mask=<m.png>` or `<file>#xywh=…&mask=<m.png>`.

- Only the box counts. Pixels outside the mask turn transparent; the mask is a PNG the size of the image or box, inside where alpha or grey is 128 or more, its path from the working directory.
- Records name the region and mask (path, sha256). A bad one exits 2 `invalid_input`.
- A file whose name matches exactly is read whole. `#use=local` marks an image never to be sent ([local images](https://github.com/clockgrove/assetgrove/blob/main/docs/local-images.md)).

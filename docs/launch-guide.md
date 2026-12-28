# Launch guide: an open asset pipeline for a Godot game

This guide takes one small game from an empty repository to a reviewed, recorded set of sprites in its Godot project. The set mixes three origins:

- art a model generated through Assetgrove;
- art a person drew;
- art from a third party, under a licence.

Once in, each is a file in the game's Git repository with an origin record, a review history and a licence.

Assetgrove and its Godot pack are independent projects. They are not affiliated with, reviewed by or endorsed by the Godot Engine project or the Godot Foundation. The pack drives a stock Godot 4.7.2 through Godot's public API. The same records work with your own manifest or sprite-atlas JSON ([handoff.md](handoff.md)).

## The example

Demo Garden is a synthetic game; its files are in [examples/launch/](examples/launch/README.md). It has three characters:

| Asset    | Origin                                                         | Edits                                                 | IPTC digital source type on hand-off                                   |
| -------- | -------------------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------- |
| `fern`   | **AI-generated** by Assetgrove (`plan`, `apply`, `pick`)       | Version 2 is a person's hand edit of the generated v1 | `trainedAlgorithmicMedia`, then `compositeWithTrainedAlgorithmicMedia` |
| `mole`   | **Human-made**: drawn by a person in Aseprite                  | None by a model; Assetgrove only renders the strip    | `digitalCreation`, declared by the person                              |
| `beetle` | **Third-party**: a sheet from an outside pack, under CC BY 4.0 | Sliced and matted by Assetgrove, no model edit        | `digitalCreation`, declared from the supplier's statement              |

## 1. Versioned source: everything lives in the game's repository

You need Node 26 or later, Git with Git LFS, and a Godot 4 project in the game repository. Demo Garden keeps its Godot project in `game/`.

Install Assetgrove and its Godot pack; `<v>` is a version from [npm](https://www.npmjs.com/package/@clockgrove/assetgrove). Core loads a listed pack only when its name resolves from the directory you run in ([extensions.md](extensions.md#loading)). Keep `node_modules/` out of Git; the empty `.gdignore` stops Godot importing the packages:

```sh
npm install -D --save-exact @clockgrove/assetgrove@<v> @clockgrove/assetgrove-godot@<v>
touch node_modules/.gdignore
```

Commit `package.json` and `package-lock.json`. Run `npx assetgrove doctor --json` and read `ready`: run `ready.fixes` in order, and doctor again, until `ready.now` is true. Then set up the repository:

```sh
npx assetgrove init --directory . --profile-preset sprite-32 --style-preset cozy-storybook --world "Demo Garden"
git lfs install
```

`init` writes the target profile (`.assetgrove/profile.json`), the style bible (`.assetgrove/art-direction/BIBLE.md`), Git LFS rules for the library's media and `.gitignore` rules. Copy each top-level field of [`profile-fragment.json`](examples/launch/profile-fragment.json) over the profile's, keeping `format`, `values` and `review`.

`init` put its LFS rules in the preset's library folder, `assets/source/`. The fragment moves the library to `game/assets/`, so move the rules too, or `pick` refuses the media as not stored in LFS:

```sh
mkdir -p game/assets
mv assets/source/.gitattributes game/assets/.gitattributes
```

The fragment's hand-off names `godot:sprite-frames`, from the Godot pack. A command refuses a profile whose pack is not loaded, so set the pack up before the first `pick`. First list it in the developer settings, with no `godot` setting yet:

```json
{
  "extensions": ["@clockgrove/assetgrove-godot"]
}
```

Run its setup, which downloads the pinned Godot 4.7.2, checks it and prints its path:

```sh
npx assetgrove extensions setup godot
```

Then put that path in the pack's setting. Setup refuses a `godot` setting that names no file, so add it only after setup:

```json
{
  "extensions": ["@clockgrove/assetgrove-godot"],
  "extensionSettings": {
    "@clockgrove/assetgrove-godot": { "godot": "/path/printed/by/setup" }
  }
}
```

The Godot pack is optional. Without it, drop `godot:sprite-frames` from the profile's `handoff`; every step but section 6 works the same.

Git is the source of truth:

- **Media** is stored in Git LFS. `pick` refuses media `.gitattributes` sets no filter for ([cloud-sessions.md](cloud-sessions.md#git-lfs)).
- **Versions** stack in each asset's review record (`<assetId>.review.json`) by sha256; older files stay in Git's history ([library.md](library.md#review-records)).
- **Editable sources** stay beside their exports, inside the library. A strip rendered from an `.aseprite` file records its path and sha256, so a later edit stages a new version ([sheet-import.md](sheet-import.md#an-editable-source-aseprite)).
- **Records are text** (`text eol=lf`; folder indexes, logs and review records union-merge), so they diff and merge like code.

Assetgrove never runs `git add` or `git commit`.

## 2. Three ways in

### `fern`: generated by a model

[`fern.json`](examples/launch/fern.json) asks for one still. Forecast it for free, then generate on your own provider key:

```sh
npx assetgrove plan --spec fern.json --bible .assetgrove/art-direction/BIBLE.md \
  --profile .assetgrove/profile.json --out .assetgrove/runs/fern-plan.json --dry-run
npx assetgrove plan --spec fern.json --bible .assetgrove/art-direction/BIBLE.md \
  --profile .assetgrove/profile.json --out .assetgrove/runs/fern-plan.json
npx assetgrove apply .assetgrove/runs/fern-plan.json
npx assetgrove pick --run .assetgrove/runs/<run> --candidate c1 --target .
```

A person confirms the spend and the pick; by default an agent never picks ([delegation](settings.md#delegation)). The provenance records every call: model, route, prompt, parameters, reference hashes, request ID, time, cost, provider terms and output grant.

### `mole`: drawn by a person

The mole's walk is a person's Aseprite file with a `walk` tag on a 32 × 32 canvas, at `game/assets/mole/mole.aseprite`. `stage-source` renders the tag into a strip, with no model call and no spend:

```sh
npx assetgrove stage-source --source game/assets/mole/mole.aseprite --spec mole-walk.json \
  --profile .assetgrove/profile.json --digital-source-type digitalCreation
npx assetgrove pick --run .assetgrove/runs/<run> --candidate c1 --target .
```

An `.aseprite` file carries no source type, so the person declares it. The provenance records the declaration and who made it; the card's `origin` reads `human-made`. Without the flag the strip stays `undeclared`, and `pick` refuses to hand it off.

### `beetle`: from a third party

The beetle is a contact sheet from an outside pack. [`beetle.origin.json`](examples/launch/beetle.origin.json) records the supplier's statement verbatim, with the source URL, `license`, `attribution` and `terms`.

`terms` is what a person read the licence to allow. Hand-off refuses an action they forbid or leave unstated ([sheet-import.md](sheet-import.md#supplier-terms)).

```sh
npx assetgrove import --sheet art/beetle-sheet.png --profile .assetgrove/profile.json --asset beetle \
  --tool "third-party pack" --origin beetle.origin.json --digital-source-type digitalCreation \
  --frames 16 --no-propose
npx assetgrove write-families --import .assetgrove/imports/<import> --target .
```

`--no-propose` skips the grouping model, so a clean sheet needs no key. Write `grouping.json` (status `confirmed`) yourself before `write-families`, and confirm the write ([sheet-import.md](sheet-import.md#what-each-step-does)). A third-party origin does not say who made the art. Declare `digitalCreation` only when the supplier says the sheet was drawn by hand; otherwise it stays `undeclared`, which no hand-off accepts.

## 3. Review

Every hand-off writes the review state `pending`. Picking is not approving.

```sh
npx assetgrove review game/assets/mole/mole-walk.md --comment "paw lifts late on frame 3" --frames 3
npx assetgrove library worklist --open
npx assetgrove approve game/assets/mole/mole-walk.md
```

`review` appends a note, here anchored to one frame of the exact version. `library worklist --open` lists open notes. `approve` records a person's approval; under headless settings it exits 8 ([library.md](library.md#review-actions)). Notes and approvals are lines in `mole-walk.review.json`, so a reviewer sees them in the pull request. `library diff` compares versions and reviews between commits ([library.md](library.md#reviewing-committed-library-changes)).

## 4. Provenance and a person's edit

A person touches up `fern`'s leaves over `game/assets/fern/idle.png`. Keep a copy of the generated version first (here `../fern-v1.png`), then adopt the edit as the next version:

```sh
npx assetgrove library adopt game/assets/fern/fern-idle.md --original ../fern-v1.png
```

A person confirms it as they confirm a pick. The new provenance keeps v1's generation calls and adds a `human-edit` step with both pixel hashes. The source type becomes `compositeWithTrainedAlgorithmicMedia`. When configured, the content credentials record v1 as a `parentOf` ingredient ([disclosure.md](disclosure.md#content-credentials)). The card's `origin` stays `ai-generated`.

What each asset carries:

| Where                     | What                                                                                                                                                                       |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<media>.provenance.json` | Calls, route, prompt, parameters, reference hashes, request IDs, cost, provider terms and their date, output grant, transform steps, source-type declaration, confirmation |
| The media file            | The IPTC digital source type and models, and optional C2PA credentials where supported ([disclosure.md](disclosure.md#the-marks))                                          |
| `<assetId>.md` (the card) | `origin` (`ai-generated`, `human-made`, `third-party` or `unknown`), the supplied evidence, source and licence, `state`, `version`, `license` and `lock`                   |
| `<assetId>.review.json`   | Every version by sha256, every note, request, resolution and approval                                                                                                      |
| `assets/manifests/…json`  | The file the game reads: here the IPTC digital source type and, for third-party art, the supplier's origin record                                                          |

## 5. Licence records

Neither record is legal advice.

- **A model's output grant.** Each route in the developer settings declares the grant its provider's terms give (`outputGrant`). Every call records it. Hand-off exits 7 `license_refused` when the target's `license` and `acceptedLicenses` do not cover the grant, or the route declares none ([design decision](decisions/licences.md#provider-output-grants)).
- **A supplier's licence.** The origin record's `license` (`CC-BY-4.0` for `beetle`) is kept verbatim in the import, provenance and card. It is the supplier's claim, not proof, and is not checked against `acceptedLicenses`. Meeting its terms is yours: `credits.report.md` and `credits.report.json` at the library's root collect every credit line to ship ([library.md](library.md#credits-report)).

The style bible's `referenceLicense` records the terms of its reference images ([target-profile.md](target-profile.md#style-bible)).

## 6. Godot import

With `godot:sprite-frames` in the profile's `handoff`, every `pick`, `write-families` and `library adopt` builds `game/characters/<assetId>.tres` for each strip. Here that is `mole` and `beetle`; the preset does not take stills like `fern`. Godot 4.7.2 runs headless in a scratch project. It imports the strips and builds one SpriteFrames per asset, with an animation per family. It saves the result and loads it back. Godot writes the `.tres` itself, so its UIDs match the `.import` files. Running Godot needs a person's approval once ([the pack's README](../packages/assetgrove-godot/README.md#what-a-hand-off-runs)).

In the Godot project:

- New strips get the preset's `.import` options; an existing `.import` is never touched, so a replaced strip keeps its UID.
- A re-export keeps animations and settings added in Godot. It exits 6 (`conflict:`) rather than overwrite a family animation the developer edited.
- Before a pick replaces a version, its confirmation lists the scenes and resources that use the asset (`details.usage`).
- A profile with crisp edges and a `palette` colour rule warns when `project.godot` leaves the texture filter at Linear. Demo Garden sets no palette rule; set Nearest for pixel art anyway. The pack never edits `project.godot`.

Check the project's hygiene, read-only and without Godot:

```sh
npx assetgrove doctor --profile .assetgrove/profile.json --target .
```

It reports orphan and duplicate UIDs, a tracked `.godot/` cache and text resources in Git LFS, each with a correction ([the pack's README](../packages/assetgrove-godot/README.md#the-doctor)).

## 7. Routes and where your data goes

A route is the provider and model that serves one operation (`still`, `edit`, `vision`, `decisions` and the rest). Routes come only from your developer settings ([settings.md](settings.md#roles-and-routes)); no repository file, plan or option can choose one. `init`'s `providers` field lists, per operation: the provider, its host, the model vendor behind a gateway (`upstream`), the recorded terms and `retention`. `retention` is `local` for a loopback or scripted provider, otherwise unrecorded.

| Route                                         | Where its data goes                                                                                             |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Vercel AI Gateway (`vercel-ai-gateway`)       | `ai-gateway.vercel.sh`, then the model's vendor (`openai` for `openai/gpt-image-2.6-sunburst`; `init` names it) |
| OpenAI or Anthropic direct                    | `api.openai.com` or `api.anthropic.com`                                                                         |
| Stability or ElevenLabs                       | `api.stability.ai` or `api.elevenlabs.io`                                                                       |
| Tripo (3D)                                    | `api.tripo3d.ai`                                                                                                |
| `openai-compatible` at a loopback `baseURL`   | Your own machine. With `"free": true` it is never billed ([models.md](models.md#local-only-recipe))             |
| `openai-compatible` at another `baseURL`      | The host you name                                                                                               |
| A pack's adapter, such as `local-style:image` | The endpoint its settings name; `local-style` takes loopback only ([local-style.md](local-style.md))            |

A route receives the prompt built from the spec and the style bible, and the bible's reference images. Every image is sent with its metadata removed: where and when it was taken and the device that took it (EXIF, XMP, IPTC) stay on your machine. A reference image (a photo, an anchor, a bible's or spec's reference) is sent as displayed. Vision and decision operations (QA verdicts, grouping, card descriptions) also receive the candidates or assets, their pixels as stored. Providers may retain what they receive.

These send nothing to any provider: `stage-source`, `import --no-propose` on a clean sheet, `write-families`, `pick`, `review`, `approve`, `library adopt`, `op`, `recipe`, `disclosure` and every library read. `doctor` reads an ElevenLabs account's tier when such a provider is configured ([settings.md](settings.md#audio-routes)). The Godot pack downloads Godot once from Godot's GitHub release and otherwise runs it locally.

A fully local setup routes `image`, `vision`, `decisions` and `planning` to loopback servers ([models.md](models.md#local-only-recipe)). With a coding agent, keep provider hosts out of the agent's shell sandbox and keys in the MCP server's environment ([keys.md](keys.md)).

## 8. Disclosure, and what it cannot promise

```sh
npx assetgrove disclosure game/assets --out disclosure.md
```

`disclosure` summarises the library's assets by kind and source type, models, providers, gateway vendors, dated provider terms and content credentials. It drafts text for Steam's AI content survey and itch.io's AI tags ([disclosure.md](disclosure.md)). `--selected` limits it to a release's files. For Demo Garden it counts `fern` as AI-made and `mole` and `beetle` as declared digital creations.

Its limits:

- **It is not a compliance claim.** What a law or store asks of your game is a question for a lawyer. Check the store text against the form the store shows.
- **Marks do not survive everything.** Godot converts imported textures into its own formats under `.godot/imported/`, and an exported game ships those. The provenance record in the repository is the source of truth.
- **The XMP mark is unsigned**, so anyone can rewrite it. C2PA credentials break when the pixels change. To sign, configure [`contentCredentials`](settings.md#content-credentials) with a certificate from a recognised authority.
- **Declarations are claims.** `human-made`, `third-party` and `digitalCreation` record what a person or supplier said, unverified. An embedded AI source type wins over a human-made declaration. An unclassified file stays `unknown`; `disclosure --selected` lists it as `unresolved`.
- **Prompts are in the record.** No prompt is written into media or the summary, but each provenance record holds one. A public game repository makes its prompts public.
- **The prompt policy is best-effort.** It refuses prompts that name a real artist, studio, game, character or person. It cannot police reference images or a model's training data ([prompt-policy.md](prompt-policy.md)).
- **AI output may not be protected by copyright** where you live. What you may do with it depends on the model's terms, which Assetgrove records.

## Where next

- Commands, their spend and what they write: [the command reference](../skills/assetgrove/references/commands.md).
- Working through a coding agent: [quick-start.md](quick-start.md) and the skills under `skills/`.
- Tile sets and 3D characters in Godot: [the Godot pack's README](../packages/assetgrove-godot/README.md).

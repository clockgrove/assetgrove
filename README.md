<img src="docs/img/icon.png" alt="Assetgrove logo: a palette cut from a log slice" width="96">

# Assetgrove

Assetgrove is a command-line tool and MCP server that generates game art (stills, sprite strips and animation sheets, material maps, rigged 3D characters) through image and 3D generation models you hold the keys for. It filters the results against your game's spec, shows a person the candidates, and writes the one they pick into the game's repository with a record of how it was made.

It is for solo developers and small teams who have chosen AI-made art and want it consistent, traceable and bounded in cost, working from a terminal or from a coding agent (Claude Code, Codex, GitHub Copilot CLI). It is a development tool: a game never depends on it at runtime.

Before you go further:

- **It is at 0.x.** It is on npm as [`@clockgrove/assetgrove`](https://www.npmjs.com/package/@clockgrove/assetgrove) and a package per pack, with each version also a [GitHub release](https://github.com/clockgrove/assetgrove/releases). 1.0.0 comes once its 1.0 gate passes ([Status](#status)).
- **Generation costs money, billed by the provider to your own account.** Assetgrove has no hosted service, sells no credits and takes no payment. Its spend caps are local estimates that refuse a call before it is made; the hard limit is the one you set with the provider ([Cost and control](#cost-and-control)).
- **Model-backed QA is advisory.** Deterministic checks filter candidates. A vision model's verdict is recorded and shown beside each candidate but filters nothing in this version ([why](docs/decisions.md#model-backed-checks-advisory-at-01)).

## Is it a fit?

A good fit when:

- you want many assets in one style, described once in a style bible, with each request built from a spec, not a freehand prompt;
- you want every file traceable: model, route, prompt, parameters, reference hashes, request IDs, time, cost and the provider's terms;
- you bring your own keys: the Vercel AI Gateway, Anthropic, OpenAI, Tripo, Stability and ElevenLabs (sound), or a local OpenAI-compatible server;
- an agent does the generating and a person keeps the decisions: by default picking, confirming spend, approving and raising spend limits. An operator's headless settings and a person's `delegation` in the developer settings can answer some confirmations instead ([Cost and control](#cost-and-control)).

A poor fit when:

- you want a hosted product with accounts, credits or an editor. There is none ([non-goals](docs/PRD.md#non-goals));
- you want art accepted automatically because a check passed. Nothing is approved without a person, and nothing is picked without one unless a person delegates it or an operator's headless settings answer the pick ([Cost and control](#cost-and-control));
- you need an engine's own import files for an engine other than Godot. Phaser, PixiJS and Three.js get what they load directly: sprite-atlas JSON, packed atlas pages with KTX2 textures, and compressed glTF (`.glb`), with `npx assetgrove atlas check` to check committed atlases in CI ([docs/handoff.md](docs/handoff.md)); any other engine gets a manifest from your own template. The optional Godot pack has Godot itself build SpriteFrames, TileSets and the imports of models and sounds;
- you need video. It isn't generated;
- you want to hide that art is AI-made. Hand-off marks each file as AI-made where its format allows, and stripping that is a [non-goal](docs/PRD.md#non-goals) ([docs/disclosure.md](docs/disclosure.md)).

## What a run looks like

A request for one still, forecast for free and then generated. The first block is the forecast on the default gateway routes. The second is the end of the same request run offline with a scripted provider that returns synthetic images, as the test suite does, so its figures are route estimates and not a bill:

```text
dry run: plan, 10 planned call(s), nothing spent
  prompt-policy  perplexity/pplx-decider-v1.2  2 x ~$0.0010
  still  openai/gpt-image-2  4 x ~$0.2500
  style-verdict  perplexity/pplx-decider-v1.2  4 x ~$0.0010
forecast $1.0060 against a $5.00 cap
```

```text
run r-f27aed8d07625dce: 4 of 4 candidates passed QA ($1.0000 spent of a $5.00 cap)
staged in .assetgrove/runs/r-f27aed8d07625dce
c1  .assetgrove/runs/r-f27aed8d07625dce/c1.png  (image/png, $0.2500)
    style-score [decision; passed, not filtered]: no constitution or spec violation (violation probability 0.00)
...
pick one with: assetgrove pick --run .assetgrove/runs/r-f27aed8d07625dce --candidate <id> --target <dir>
```

`pick` then writes the image, your game's manifest, a provenance record and a library card into the game repository, with review pending.

## Quick start

One path from nothing to a first picked asset, at a terminal. Steps 1 to 4 are free and need no key. To work through a coding agent instead, follow [docs/quick-start.md](docs/quick-start.md).

You need Node 24, Git with Git LFS, and a game repository (any Git work tree). For step 5 you also need a [Vercel AI Gateway](https://vercel.com/docs/ai-gateway) API key, with a budget or prepaid credits set on the Vercel side.

**1. Install Assetgrove** in the game repository's root, as a dev dependency pinned to one version (`<v>`: the version you want, the latest shown on [npm](https://www.npmjs.com/package/@clockgrove/assetgrove)), and keep the packages out of Git:

```sh
npm install -D --save-exact @clockgrove/assetgrove@<v>
echo "node_modules/" >> .gitignore
```

`npx assetgrove` runs it, in every step below. For a Godot project, the Godot pack installs beside it in the same line: `npm install -D --save-exact @clockgrove/assetgrove@<v> @clockgrove/assetgrove-godot@<v>` ([the launch guide](docs/launch-guide.md) sets it up).

**2. Create the developer settings.** They are one file per user, outside every repository, and the only place that names providers and spend limits. `npx assetgrove settings path` prints where the file goes (`~/.config/assetgrove/settings.json` by default); make its folder (`mkdir -p ~/.config/assetgrove`). The smallest file for the gateway names the provider and declares the limit you set with it:

```json
{
  "format": "assetgrove-settings/2",
  "providers": {
    "gateway": {
      "adapter": "vercel-ai-gateway",
      "limit": { "kind": "key-budget", "usd": 20, "period": "monthly" }
    }
  }
}
```

`npx assetgrove settings check` then prints `limit declared` for `gateway`.

**3. Set up the game repository.** In its root:

```sh
npx assetgrove init --directory . --profile-preset sprite-32 --style-preset cozy-storybook --world "My World"
git lfs install
```

`init` writes the target profile (`.assetgrove/profile.json`), a starter style bible (`.assetgrove/art-direction/BIBLE.md`), a prompt template, an `art-direction` skill for your agent, Git LFS rules for `assets/source/` and `.gitignore` rules for the run folders. It writes no key and no settings, and lists the steps left to a person.

**4. Describe one asset and forecast it.** Save this as `specs/fern.json`:

```json
{ "kind": "still", "assetId": "fern", "animationFamily": "idle" }
```

```sh
npx assetgrove plan --spec specs/fern.json --bible .assetgrove/art-direction/BIBLE.md \
  --profile .assetgrove/profile.json --out .assetgrove/runs/fern-plan.json --dry-run
```

It prints the forecast shown above and the spend left under each cap, and writes nothing. If you see that, the setup works.

**5. Generate (paid; the forecast is about $1 on the default routes).** Put the key in this shell's environment only, never in a file in a repository:

```sh
export AI_GATEWAY_API_KEY=...
npx assetgrove plan --spec specs/fern.json --bible .assetgrove/art-direction/BIBLE.md \
  --profile .assetgrove/profile.json --out .assetgrove/runs/fern-plan.json
npx assetgrove apply .assetgrove/runs/fern-plan.json
```

`plan` asks you to confirm the spend, then compiles the prompts into `fern-plan.json` for you to read; it makes no image. `apply` generates exactly that plan and lists the candidates that passed QA, each with its reasons. Open `contact.png` in the run directory to see them side by side.

**6. Pick one.**

```sh
npx assetgrove pick --run .assetgrove/runs/<run> --candidate c1 --target .
```

Success is these files in the game repository, ready to commit:

```text
assets/source/fern/idle.png                  the image, with content credentials
assets/source/fern/idle.png.provenance.json  how it was made
assets/manifests/fern/idle.json              your manifest, review status "pending"
assets/source/fern/fern-idle.md              the asset's card
assets/source/fern/fern-idle.review.json     its review record
assets/source/index.md, fern/index.md, fern/log.md
assets/source/credits.report.json            the library's credits report, and
assets/source/credits.report.md              the same as Markdown, to ship with the game
```

Why it works: the prompt is composed from the spec, the style bible and the profile's frame size, so the next asset you ask for is drawn to the same rules. To go one step further, ask for another round with a note (`npx assetgrove apply .assetgrove/runs/fern-plan.json --round 2 --note "darker, broader fronds"`), or give `BIBLE.md` your own reference images and palette ([docs/generation-knobs.md](docs/generation-knobs.md#start-a-world)).

## How it works

Three files in the game repository describe a request, and one file outside it holds everything about money and keys:

- **Asset spec**: one asset. Its kind (`still`, `sprite-strip`, `character-3d` or `prop-3d`), id, animation family, frames and anchor.
- **Style bible**: the world's look. Palette, tone, reference images, things to avoid.
- **Target profile**: the game's side. Frame size, where files go, the manifest template, an optional validator command.
- **Developer settings**: per user, never in a repository. Providers, routes, caps and limits.

A **run** is one request's directory under `.assetgrove/runs/`. It holds **candidates**. A **pick** hands one candidate off to the game.

| Who               | Does what                                                                                                                    |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Models            | Propose candidates, through provider adapters, within the run's cap.                                                         |
| Post-processing   | Brings each candidate to spec: true alpha, crop and scale to the frame grid, palette, pivot.                                 |
| QA                | Deterministic checks drop a failing candidate. Model-backed checks are recorded beside it as advisory.                       |
| The prompt policy | Refuses a prompt that names a real artist, studio, game, character or person, before any spend.                              |
| An agent, if used | Plans, dry-runs, generates and stages. By default it never confirms spend, picks, approves or raises a limit.                |
| A person          | Confirms spend, picks, and approves (`npx assetgrove approve`), unless the settings delegate a confirmation (below).         |
| The game          | Its own validator, run by `pick`, and its own review decide what ships. Media is stored as the game's `.gitattributes` says. |

Two ways to generate lead to the same `pick`, both from the one style bible, the `BIBLE.md` that `init` writes: `plan` then `apply` (a plan you can read first), and `stage` (one step). `stage`, sheets and 3D also need reference images of the subject and a perspective sample in the bible ([docs/target-profile.md](docs/target-profile.md#style-bible)).

## What it records, and where to look

| Where                                | What                                                                                                                                    |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `.assetgrove/runs/<run>/`            | `request.json`, `run.json` (candidates, QA reasons, cost), `contact.png`, each candidate with its provenance, the journaled calls.      |
| `<media>.provenance.json`            | Model, route, prompt, parameters, reference hashes, request IDs, times, cost, provider terms, output grant, how the pick was confirmed. |
| The card, review record and `log.md` | The asset's state, versions, comments and history ([docs/library.md](docs/library.md)).                                                 |
| `<stateDir>/spend.jsonl`             | The spend ledger across runs. `stateDir` is `~/.local/state/assetgrove` by default, outside every repository.                           |

`npx assetgrove runs list`, `runs show`, `spend status`, and `ls` and `cat` on the `asset://` tree read these and spend nothing ([docs/library.md](docs/library.md#the-asset-tree)). `npx assetgrove disclosure` summarises the library's AI use for store surveys.

## Cost and control

- **Who bills:** the provider, on your key. A dry run forecasts from route estimates and spends nothing.
- **Local caps** refuse a paid call before it is made (exit 3): one run (`caps.runUsd`, $5; `--cap` may only lower it), the last 24 hours (`caps.dailyUsd`, $10) and one work item (`caps.workItemUsd`, $5, named by `--work-item` or `ASSETGROVE_WORK_ITEM`).
- **The ledger is an estimate.** Where a provider reports per-call cost (the gateway, Tripo), a run reconciles against it, and an unexplained gap holds further paid runs until a person acknowledges it. Anthropic and OpenAI report no usage to an ordinary key, so their calls count at the route estimate.
- **The provider's limit is the hard one.** A paid call to a provider with no declared `limit` is refused, but the declaration is yours: Assetgrove can check it only against a prepaid balance (`npx assetgrove spend check`).
- **A person confirms every paid run, by default.** At a terminal the command asks. Anywhere else it exits 8 with an id for `npx assetgrove confirm <id>`. Two settings, each set by hand in the developer settings outside the repository, change that: an operator's headless settings (`headless.operator`, for CI and other unattended runs) answer the confirmations they cover and record the operator, and a person's `delegation` lets an agent's own call answer the `spend`, `pick` or `command` confirmations it names, recorded as delegated. Every cap still applies, and nothing but a person approves an asset ([docs/settings.md](docs/settings.md#delegation)).
- **What the caps do not stop:** spending outside Assetgrove, or an agent set on getting round its harness ([what the controls stop](docs/PRD.md#what-the-controls-stop-and-what-they-dont)).

Details: [docs/settings.md](docs/settings.md#caps-and-ledger).

## Keys and providers

Keys are read from environment variables, never from a file, and never printed. A paid command refuses to run in a repository that tracks a live key. Each provider is an entry in the developer settings with its own declared `limit`. Several can be configured at once, and `roles` and `routes` there choose which serves each operation ([docs/settings.md](docs/settings.md#roles-and-routes)).

| Provider (adapter)                      | Key variable         | Serves                                                                           |
| --------------------------------------- | -------------------- | -------------------------------------------------------------------------------- |
| Vercel AI Gateway (`vercel-ai-gateway`) | `AI_GATEWAY_API_KEY` | Every 2D operation by default ([default routes](docs/models.md#default-routes)). |
| OpenAI (`openai`)                       | `OPENAI_API_KEY`     | Image, edit, vision, decisions, planning.                                        |
| Anthropic (`anthropic`)                 | `ANTHROPIC_API_KEY`  | Vision, decisions, planning. No image models: pair it with another provider.     |
| Tripo (`tripo`)                         | `TRIPO_API_KEY`      | 3D models, rigs and clips.                                                       |
| Stability (`stability`)                 | `STABILITY_API_KEY`  | Sound: Stable Audio, the default audio route.                                    |
| ElevenLabs (`elevenlabs`)               | `ELEVENLABS_API_KEY` | Sound effects, on a paid ElevenLabs plan.                                        |
| Local server (`openai-compatible`)      | none unless `keyEnv` | What you route to it. Free only on a loopback address.                           |

Get each key from that provider's own console and set its budget there. `keyEnv` on an entry names another variable. A setup with no network at all is in [docs/models.md](docs/models.md#local-only-recipe). With a coding agent, keep the key in the MCP server's environment at user scope, not in the agent's shell or the project; the per-harness steps and their limits are in [docs/keys.md](docs/keys.md). Providers may retain the prompts and reference images they receive, and `init` lists where each route sends data.

## When a command refuses

Decide on the exit code and, with `--json`, on `error.code`, never on the message.

| Exit | Situation                                                                | What you do                                                                                        |
| ---- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| 2    | `route_unavailable`: no configured provider serves the operation         | Add a provider, or a role, to the developer settings.                                              |
| 2    | `settings_invalid` naming `HTTPS_PROXY` or another proxy or TLS variable | Unset it, or list it under `environment.allow` ([docs/settings.md](docs/settings.md#environment)). |
| 2    | `key_tracked`, `git_required` or `lfs_required`                          | Remove the key from the tracked file; work in a Git work tree; run `init` to map media to LFS.     |
| 2    | A reference image does not decode                                        | It is an unfetched Git LFS pointer: run `git lfs pull`.                                            |
| 3    | `cap_refused`, `provider_limit_undeclared` or `spend_hold`               | Ask for less, declare the provider's limit, or review the hold in `npx assetgrove spend status`.   |
| 4    | Provider error: the key variable is not set, or every candidate failed   | Set the key; read the reason given for each candidate.                                             |
| 5    | QA found nothing: no candidate passed, or a check failed                 | Read the reasons in `run.json`; change the spec, the bible or the note and run again.              |
| 6    | The target's validator or a hand-off check rejected what was written     | Fix what the validator or `error.problems` names, then pick again.                                 |
| 7    | Licence refused: the provider's output grant does not fit the target     | Nothing was written. Use a route whose grant fits the licence the profile declares.                |
| 8    | `confirmation_required`                                                  | A person runs `npx assetgrove confirm <id>` at a terminal, then the same command again.            |
| 9    | `prompt_refused`                                                         | Describe the look in plain visual words, not by a name.                                            |

Exit 1 is an unexpected internal error; please [report it](https://github.com/clockgrove/assetgrove/issues/new?template=bug.yml). An interrupted paid run resumes from its journal when you run the same command again, and does not pay twice for a finished call. Every code is listed in the [skill](skills/assetgrove/SKILL.md#exit-codes).

## Beyond a first still

- **Animation.** `import` slices a contact sheet from any tool into frames and proposes families; `generate-sheet` has a model draw a whole cycle as one sheet first. A person confirms the grouping and `write-families` writes one strip per family. `animation-qa` checks motion templates, loops and continuity and writes onion-skin and looping previews; `fix-frame` regenerates one bad frame. See [docs/sheet-import.md](docs/sheet-import.md) and [docs/animation.md](docs/animation.md).
- **3D props.** A `prop-3d` spec stages static `.glb` candidates (furniture, plants, fences, small buildings) from approved references, scaled to a height or fitted inside a size box and checked against the target's budgets. See [docs/props-3d.md](docs/props-3d.md).
- **3D characters.** A `character-3d` spec stages rigged, animated `.glb` candidates from an approved turnaround (Tripo by default), checked with the Khronos glTF validator and the target's budgets. `rig`, `lod` and `look-dev` refine a picked model. See [docs/characters-3d.md](docs/characters-3d.md) and [docs/look-dev.md](docs/look-dev.md).
- **Changes and variations.** `request-change` edits marked regions of a picked asset, `vary` makes variations of a candidate, `compare` measures a candidate against the version before, and `audit` scores a set for style and identity.
- **Local image operations.** `op` and `recipe` matte, trim, scale, slice and convert any image, generated or not, with a provenance record and no model call ([docs/transform.md](docs/transform.md)).
- **Art you already have.** `stage-source` takes an Aseprite file, a still or a sound you already have, with no model call, and `import --spec` takes a bought tile sheet by cell, with its origin on record ([docs/sheet-import.md](docs/sheet-import.md#a-still-you-already-have)).
- **Imported tile sheets.** A bought or hand-drawn sheet in a published autotile layout keeps its grid, gets cell labels a person confirms and animated tiles ([the tiles pack](packages/assetgrove-tiles/README.md#the-tilessheet-kind-a-bought-or-hand-drawn-sheet)).
- **Shared atlas pages and KTX2.** The `atlas-pack` preset packs strips and stills onto shared pages with one index, as PNG and GPU-compressed KTX2, and `atlas check` checks them in CI ([docs/handoff.md](docs/handoff.md#packed-atlas-pages)).
- **Compressed GLBs.** A picked model is handed off as a meshopt-compressed `.glb` with KTX2 textures where the profile asks ([docs/characters-3d.md](docs/characters-3d.md#compression)).
- **Sprites from 3D.** `render-sprite` draws a `.glb` at the profile's fixed camera as a still or a strip, with no model call ([docs/rendered-sprites.md](docs/rendered-sprites.md)).
- **Credits report.** Every pick writes `credits.report.md` at the library's root, every required credit line and licence to ship with the game ([docs/library.md](docs/library.md#credits-report)).
- **Storage levels.** An asset can be `public`, `private` (kept out of Git, copied to a store) or `local` ([docs/storage.md](docs/storage.md)).
- **Per-asset frame size and time.** A spec's `frames` (`width`, `height`, `durationMs`) win over the profile's ([docs/target-profile.md](docs/target-profile.md#asset-spec)).
- **Sound.** `sfx`, `ambience` and `music` specs stage audio candidates that a person listens to and picks, with loudness checks and renditions for any engine. Sound needs `STABILITY_API_KEY` (Stability, the default audio route) or `ELEVENLABS_API_KEY` (ElevenLabs, set as `roles.audio` when both are configured; [docs/settings.md](docs/settings.md#audio-routes)). See [docs/audio.md](docs/audio.md) and [docs/PRD-audio.md](docs/PRD-audio.md).
- **Tiles.** The optional [`@clockgrove/assetgrove-tiles`](packages/assetgrove-tiles/README.md) pack makes a corner-16 terrain tile set between two terrains as one atlas, checked for its grid and its seams, and a sheet of nine object tiles held to its grid and the palette.
- **Icons.** The optional [`@clockgrove/assetgrove-icons`](packages/assetgrove-icons/README.md) pack makes an icon family, one icon per asset at one size, checked against the backgrounds it will sit on.
- **Search.** The optional [`@clockgrove/assetgrove-search`](packages/assetgrove-search/README.md) package finds picked assets and lists near matches before a paid run.
- **Godot.** The optional [`@clockgrove/assetgrove-godot`](packages/assetgrove-godot/README.md) pack hands assets off to a Godot project, each resource built, saved and reloaded by a pinned headless Godot 4.7.2 so its UIDs match the project's imports: strips as one SpriteFrames per character with every animation family in it, tile sheets as TileSets, `.glb` models imported and checked, and sounds with their import settings and variant-set randomizers. The [launch guide](docs/launch-guide.md) walks a whole Godot workflow, from generated, hand-drawn and third-party art to review, provenance and disclosure.

`npx assetgrove --help` lists every command and `npx assetgrove <command> --help` its options. The [command reference](skills/assetgrove/references/commands.md) says what each one spends and writes.

## Use from a coding agent

`npx assetgrove mcp` serves every command as an MCP tool and the library as `asset://` resources. The skills under `skills/` teach an agent the contract: install them with `npx skills add clockgrove/assetgrove`, or copy `skills/assetgrove/` to `.claude/skills/assetgrove/` (Claude Code, Copilot) or `.agents/skills/assetgrove/` (Codex, Copilot).

- Agents pass `--json`: stdout is one JSON document and logs go to stderr. Assetgrove prompts only when stdin and stderr are a terminal, which an agent's shell is not, so a step that needs a person exits 8.
- Agents dry-run first, name the work item, and hand the run directory and candidate ids to a person. By default they never run `pick`, `write-families`, `approve` or `confirm`; a person's `delegation` in the developer settings can let an agent pick or confirm spend ([docs/settings.md](docs/settings.md#delegation)), never approve or write families.
- Assetgrove reaches only the configured providers' hosts: `ai-gateway.vercel.sh`, `api.openai.com`, `api.anthropic.com`, `api.tripo3d.ai`, `api.stability.ai`, `api.elevenlabs.io`, or a provider's `baseURL`. Keep those hosts out of the agent's shell sandbox; only the MCP server process needs them ([docs/keys.md](docs/keys.md)).

## Documentation

| To                                                                         | Read                                                                                                                           |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Follow one workflow from mixed-origin art into Godot                       | [docs/launch-guide.md](docs/launch-guide.md)                                                                                   |
| See a finished sample set: a prop, a character, a strip, tiles and a sound | [docs/examples/sample-set](docs/examples/sample-set/README.md)                                                                 |
| Set up through Claude Code or another harness                              | [docs/quick-start.md](docs/quick-start.md), [docs/keys.md](docs/keys.md)                                                       |
| Write a spec, a style bible or a target profile                            | [docs/target-profile.md](docs/target-profile.md), [docs/generation-knobs.md](docs/generation-knobs.md)                         |
| Configure providers, routes, caps and limits                               | [docs/settings.md](docs/settings.md), [docs/models.md](docs/models.md)                                                         |
| Hand off to an engine or an atlas format                                   | [docs/handoff.md](docs/handoff.md)                                                                                             |
| Browse, review, approve and change picked assets                           | [docs/library.md](docs/library.md)                                                                                             |
| Animate, build 3D characters, derive material maps                         | [docs/animation.md](docs/animation.md), [docs/characters-3d.md](docs/characters-3d.md), [docs/materials.md](docs/materials.md) |
| Know what the prompt policy refuses                                        | [docs/prompt-policy.md](docs/prompt-policy.md)                                                                                 |
| Understand AI marks, content credentials, disclosure                       | [docs/disclosure.md](docs/disclosure.md)                                                                                       |
| Extend Assetgrove with a package (a pack, and its test kit)                | [docs/extensions.md](docs/extensions.md)                                                                                       |
| See why it is built this way, and what is planned                          | [docs/decisions.md](docs/decisions.md), [docs/PRD.md](docs/PRD.md), [docs/PLAN.md](docs/PLAN.md)                               |

## Status

Core and its packs are at 0.x, published to npm by the release workflow through npm trusted publishing, with provenance ([npm](https://www.npmjs.com/package/@clockgrove/assetgrove) shows the latest). Each version is also a [GitHub release](https://github.com/clockgrove/assetgrove/releases) whose tarballs a release run built, attested and tested on three systems ([docs/release.md](docs/release.md)). 1.0.0 is published from the 1.0 gate that `pnpm gate` checks. A game pins a version as a dev dependency (`npm install -D --save-exact @clockgrove/assetgrove@<v>`, then `npx assetgrove`), as the [quick start](#quick-start) does. It runs on Node 24, and its test suite runs on Linux, macOS and Windows. Until 1.0, pull requests from outside are not taken: report a bug or ask for a feature with the issue forms, and bring questions and feedback to [Discussions](https://github.com/clockgrove/assetgrove/discussions) ([Getting help](#getting-help)).

## Getting help

- **Questions and feedback:** [GitHub Discussions](https://github.com/clockgrove/assetgrove/discussions).
- **Bugs:** [open a bug report](https://github.com/clockgrove/assetgrove/issues/new?template=bug.yml), with the output of `npx assetgrove doctor --profile <your profile> --json`.
- **Feature requests:** [open a feature request](https://github.com/clockgrove/assetgrove/issues/new?template=feature.yml).
- Never paste a key, a token or private art in an issue or a discussion.
- **Security:** report privately, as [SECURITY.md](SECURITY.md) describes.
- **Contributing:** until 1.0, pull requests from outside contributors are not taken. See [CONTRIBUTING.md](CONTRIBUTING.md) and the repository rules in [AGENTS.md](AGENTS.md).
- **Licence:** [MIT](LICENSE).

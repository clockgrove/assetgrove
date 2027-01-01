<img src="https://media.githubusercontent.com/media/clockgrove/assetgrove/main/docs/img/icon.png" alt="Assetgrove logo: a smiling palette cut from a log slice" width="96">

# Assetgrove

[![npm](https://img.shields.io/npm/v/@clockgrove/assetgrove)](https://www.npmjs.com/package/@clockgrove/assetgrove)
[![Downloads](https://img.shields.io/npm/dm/@clockgrove/assetgrove)](https://www.npmjs.com/package/@clockgrove/assetgrove)
[![CI](https://github.com/clockgrove/assetgrove/actions/workflows/ci.yml/badge.svg)](https://github.com/clockgrove/assetgrove/actions/workflows/ci.yml)
[![Node](https://img.shields.io/node/v/@clockgrove/assetgrove)](https://www.npmjs.com/package/@clockgrove/assetgrove)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/clockgrove/assetgrove/blob/main/LICENSE)

Make game assets (stills, sets of props, sprite strips, jointed puppets, layered scenes, 3D models, voices and sounds) with your own model keys, checked against your game's spec and written into your repository with their provenance.

<img src="https://media.githubusercontent.com/media/clockgrove/assetgrove/main/docs/img/nugget-video-to-3d.png" alt="Left: a phone video frame of Nugget, a small cream long-haired dog, on a bed. Middle: a painted turnaround sheet of him from front, three-quarter, side and back. Right: the rigged 3D model, repainted in the same cream coat." width="100%">

Nugget, from a 21-second phone video. `turnaround --video` picked a sharp frame for each view and drew the turnaround in the game's style. `stage` built a rigged 3D model from it, and `look-dev` repainted the model's coat to match. A person picked each step's result. Provider fees for the whole run: $2.19.

Assetgrove is free (MIT) and has no hosted service. You pay only the AI providers you use, and they bill you directly.

## Which package

| You want to                                                                                       | Use                                                                                                               |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Make a game's art and sound ahead of time, check it, pick the best and keep it in your repository | `@clockgrove/assetgrove`, this package                                                                            |
| Make a picture, a spoken line or a sound from your own program while it runs                      | [`@clockgrove/assetgrove-make`](https://www.npmjs.com/package/@clockgrove/assetgrove-make), a library with no CLI |

A game that only ships finished assets needs neither at runtime.

## Requirements

- Node 26 or later.
- Git with [Git LFS](https://git-lfs.com).
- For paid steps, a provider key (such as [Vercel AI Gateway](https://vercel.com/docs/ai-gateway)) with a spend limit set on the provider's side.

## What is in the box

- **The `assetgrove` CLI:** plan, generate, check, pick and approve assets.
- **An MCP server:** `npx assetgrove mcp` serves every command but `confirm` as a tool to your agent.
- **Agent skills:** `init` installs `assetgrove`, `assetgrove-art-direction` and `assetgrove-make` in both `.agents/skills` and `.claude/skills`. For guidance before setup, use `npx skills add clockgrove/assetgrove`. It installs selected skills without creating a bible or installing libraries. `extensions add <name>` installs the matching skill for `godot`, `icons` or `tiles` in both folders. If it exits 8 with a confirmation request, run `npx assetgrove confirm <id>` to write settings, then repeat `npx assetgrove extensions add <name>` to install the skill and run any setup. Rerunning either Assetgrove command refreshes its packaged files, replacing local edits.
- **Packs**, optional add-ons:
  - [`@clockgrove/assetgrove-godot`](https://www.npmjs.com/package/@clockgrove/assetgrove-godot): Godot resources for strips, tile sets, models and sounds.
  - [`@clockgrove/assetgrove-icons`](https://www.npmjs.com/package/@clockgrove/assetgrove-icons): UI icon families, checked for contrast against their backgrounds.
  - [`@clockgrove/assetgrove-tiles`](https://www.npmjs.com/package/@clockgrove/assetgrove-tiles): terrain and object tile sets in standard autotile layouts.

## Quick start

In your game's Git repository. Steps 1 to 5 spend nothing and need no key.

**1. Install:**

```sh
npm install -D @clockgrove/assetgrove
echo "node_modules/" >> .gitignore
```

**Already have a 3D model?** Skip the provider steps. Use `stage-source --source door.glb` with a `prop-3d` or `character-3d` spec, then review the turntable before picking. [Free quick start](https://github.com/clockgrove/assetgrove/blob/main/docs/quick-start.md#bring-your-own-3d-model).

**2. Declare your provider's limit.** Here, a Vercel AI Gateway key's budget:

```sh
npx assetgrove settings change --limit provider=vercel-ai-gateway,kind=key-budget,usd=20,period=monthly
```

`settings change` exits 8 and ends with `run: assetgrove confirm` and the change's id. Assetgrove is installed in this project, so run that command with `npx` in front (`npx assetgrove confirm` and the id): it writes your developer settings ([who writes them](https://github.com/clockgrove/assetgrove/blob/main/docs/settings.md#who-writes-the-file)).

**3. Check your setup.** `doctor` spends nothing. If `ready.now` is false, `ready.fixes` lists the steps:

```sh
git lfs install
npx assetgrove doctor --json
```

**4. Set up the repository:**

```sh
npx assetgrove init --directory . --profile-preset sprite-32 --style-preset cozy-storybook --world "My World"
```

`init` writes the target profile, a starter style bible, Git LFS rules and the three core skills.

**5. Forecast one asset for free:**

```sh
mkdir -p specs && echo '{ "kind": "still", "assetId": "fern", "animationFamily": "idle" }' > specs/fern.json
npx assetgrove plan --spec specs/fern.json --bible .assetgrove/art-direction/BIBLE.md \
  --profile .assetgrove/profile.json --out .assetgrove/runs/fern-plan.json --dry-run
```

**6. Generate (paid).** Enter your key without echo, never in a file. `plan` asks you to confirm the spend:

```sh
read -rs VERCEL_AI_GATEWAY_API_KEY && export VERCEL_AI_GATEWAY_API_KEY
npx assetgrove plan --spec specs/fern.json --bible .assetgrove/art-direction/BIBLE.md \
  --profile .assetgrove/profile.json --out .assetgrove/runs/fern-plan.json
npx assetgrove apply .assetgrove/runs/fern-plan.json
```

**7. Pick a candidate.** `RUN` is the run `apply` made, which `runs list` names. Compare the candidates in its `contact.png`, then commit what `pick` writes. Its review stays pending until a person runs `approve`:

```sh
RUN="$(npx assetgrove runs list --json | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).runs.find((run) => run.command === "apply").runDir')"
npx assetgrove pick --run "$RUN" --candidate c1 --target .
```

## Use it in Claude Code

Register the MCP server and store your key without echo, in your terminal, then restart Claude Code:

```sh
npx assetgrove keys --harness claude-code --providers vercel-ai-gateway
```

Then ask the agent to set up Assetgrove and make your first asset. It can propose settings, plan and generate; only you confirm spend and approve assets. The [Claude Code walkthrough](https://github.com/clockgrove/assetgrove/blob/main/docs/quick-start.md) covers it end to end, and [keys](https://github.com/clockgrove/assetgrove/blob/main/docs/keys.md) covers other harnesses and key safety.

## Learn more

- [Settings, caps and limits](https://github.com/clockgrove/assetgrove/blob/main/docs/settings.md)
- [Launch guide](https://github.com/clockgrove/assetgrove/blob/main/docs/launch-guide.md): mixed-origin art to a reviewed set in Godot.
- [All docs](https://github.com/clockgrove/assetgrove/blob/main/docs/README.md)

## Get help

[Report a bug](https://github.com/clockgrove/assetgrove/issues/new?template=bug.yml), [request a feature](https://github.com/clockgrove/assetgrove/issues/new?template=feature.yml) or ask in [Discussions](https://github.com/clockgrove/assetgrove/discussions). Report a vulnerability [privately](https://github.com/clockgrove/assetgrove/blob/main/SECURITY.md). To contribute, see [CONTRIBUTING.md](https://github.com/clockgrove/assetgrove/blob/main/CONTRIBUTING.md).

## License

[MIT](https://github.com/clockgrove/assetgrove/blob/main/LICENSE). Three dependencies carry LGPL code as WebAssembly, installed as separate packages: `@audio/encode-mp3` (LAME), `mpg123-decoder` (mpg123) and `libheif-js`.

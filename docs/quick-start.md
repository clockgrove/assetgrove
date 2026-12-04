# Quick start

The short path from nothing to a first committed asset in a Godot game, in Claude Code. Other harnesses follow the same steps with their own recipe in [keys.md](keys.md). The words this page uses (style bible, target profile, manifest, provenance, card, review) are explained in the README's [How it works](../README.md#how-it-works).

You need Node 24, Git with Git LFS, Godot 4.7.2 on your `PATH` as `godot`, a game repository holding a Godot 4 project (`project.godot` at its root), and one provider key with a spend limit set at the provider.

Run every command below in the game repository. Each step's shell block is what the agent runs for you, or what you run yourself.

## 1. Install

Install Assetgrove from npm as a dev dependency of the game, pinned to one version: `<v>` is the version you want, the latest one shown on [npm](https://www.npmjs.com/package/@clockgrove/assetgrove). Then keep the packages out of Git, and keep Godot from importing them:

```sh
npm install -D --save-exact @clockgrove/assetgrove@<v> # timed-run: install
echo "node_modules/" >> .gitignore
touch node_modules/.gdignore
```

`npx assetgrove` runs the installed CLI. This page needs no pack; the optional Godot pack, which builds Godot resources for animated strips, tile sets, models and sounds, is set up in the [launch guide](launch-guide.md#1-versioned-source-everything-lives-in-the-games-repository).

## 2. Keys: register the server

Each step carries its id from the Claude Code recipe; [keys.md](keys.md#claude-code) gives the exact deny rules for each one. `init` (step 3) returns the same steps, with your own config and state directories filled in, and `npx assetgrove settings path --json` prints those directories (`configDir`, `stateDir`).

- `key:claude-code.user-scope`: register the server at user scope, with the key in the server's env:

  ```sh
  claude mcp add --scope user --env AI_GATEWAY_API_KEY=<key> assetgrove -- node "$PWD/node_modules/@clockgrove/assetgrove/dist/cli.js" mcp # timed-run: register
  ```

- `key:claude-code.deny-read`: in `~/.claude/settings.json`, deny reads of `~/.claude.json`, the config directory and the state directory, in the tools and in the sandbox ([the rules](keys.md#claude-code)).
- `key:claude-code.deny-edit`: in the same file, deny edits to the config and state directories.
- `key:claude-code.no-provider-hosts`: keep the provider hosts out of the sandbox network allowlist.
- `key:claude-code.shell-env`: do not export the key from a shell profile the agent's shell starts with.

Never put the key in the game repository, in a project-scope `.mcp.json` or in the agent's shell.

## 3. init

In Claude Code, in the game repository, ask the agent to set up Assetgrove. It runs the `init` tool, the same as:

```sh
npx assetgrove init --directory . --profile-preset sprite-32 --style-preset cozy-storybook --world "My World" --json
git lfs install
```

`init` writes the target profile (`.assetgrove/profile.json`: your game's frame size, where files go and the manifest each asset gets), the style bible (`.assetgrove/art-direction/BIBLE.md`: your world's look, which every prompt is built from), the prompt template, the `art-direction` skill in `.claude/skills/` and `.agents/skills/`, Git LFS rules for the library's media and `.gitignore` rules for the output folders. It refuses a repository that tracks a key, and never writes a key, the settings file or a harness config. Running it again changes nothing. It returns the steps still to take, the questions to draft the bible with, the audio loudness question (`audio.loudness` has no default; init offers the EBU R128 reference of −23 LUFS and −1 dBTP and writes nothing), and where each route sends data (`providers`). Providers may retain what they receive.

## 4. Settings: caps and the provider's limit

The developer settings are one file per user, outside every repository. Make its folder first (`configDir` from `npx assetgrove settings path --json`; `~/.config/assetgrove` by default, `%APPDATA%\assetgrove` on Windows):

```sh
mkdir -p ~/.config/assetgrove
```

The agent calls `settings_change` with the caps and your provider's limit; you confirm them in the form, or with `npx assetgrove confirm <id>` at a terminal. Only your confirmation writes the settings. Provider endpoints, roles and packs are hand edits ([settings.md](settings.md)). Then the agent shows whether each provider's limit is declared and verified:

```sh
npx assetgrove spend check
```

## 5. A first asset

Ask the agent for an asset. Straight after `init`, it describes one still, forecasts it for free, plans with `plan` and generates with `apply`, and hands you the run directory and candidate ids. The spec names the asset (`assetId`) and its `animationFamily`: a still has no animation, but the family still names the image, as `fern/idle.png`, the way a strip's family names its strip.

```sh
mkdir -p specs && echo '{ "kind": "still", "assetId": "fern", "animationFamily": "idle" }' > specs/fern.json
npx assetgrove plan --spec specs/fern.json --bible .assetgrove/art-direction/BIBLE.md --profile .assetgrove/profile.json --out .assetgrove/runs/fern-plan.json --dry-run
npx assetgrove plan --spec specs/fern.json --bible .assetgrove/art-direction/BIBLE.md --profile .assetgrove/profile.json --out .assetgrove/runs/fern-plan.json # timed-run: plan
npx assetgrove apply .assetgrove/runs/fern-plan.json # timed-run: apply
```

`plan` asks you to confirm the spend and compiles the prompts; `apply` generates exactly that plan and lists the candidates that passed QA. `stage`, sheets and 3D read the same `BIBLE.md`, and also need reference images of the subject (anchors naming its `subject`) and a `perspective` sample: add them to the bible first ([target-profile.md](target-profile.md#style-bible)). You look at the candidates (`contact.png` in the run directory shows them side by side) and pick one:

```sh
npx assetgrove pick --run .assetgrove/runs/<run> --candidate c1 --target . # timed-run: pick
```

`pick` writes the image, its manifest (the file your game reads), its provenance (how it was made: model, prompt, cost) and its card (the asset's page in the library), with review pending: picked, not yet approved by a person (`npx assetgrove approve`). It warns that the image's content credentials are signed with Assetgrove's local development certificate, which no C2PA trust list holds. That is expected; name your own certificate in the settings before you release ([settings.md](settings.md#content-credentials)).

## 6. Open it in Godot, and commit

Have Godot import the project headless, so its `.import` files are committed with the asset, and keep Godot's cache out of Git. Godot's exit code does not report an import error, so read its output: a line starting `ERROR:` (or `SCRIPT ERROR:`, `USER ERROR:` and the like) is one.

```sh
echo ".godot/" >> .gitignore
godot --headless --path . --import
```

Then commit it as any other change:

```sh
git add -A && git commit -m "Add the first asset"
```

# Quick start

The short path from nothing to a first committed asset in a Godot game, in Claude Code. Other harnesses follow the same steps with their own recipe in [keys.md](keys.md).

You need Node 24, Git with Git LFS, Godot 4.7.2 on your `PATH` as `godot`, a game repository holding a Godot 4 project (`project.godot` at its root), and one provider key with a spend limit set at the provider.

Run every command below in the game repository. Each step's shell block is what the agent runs for you, or what you run yourself. The bar is a first committed asset in 10 minutes, and an automated run times this page from the packed release: it runs these shell blocks in order, as written, on a fresh machine ([release.md](release.md#the-timed-quick-start)). A line ending in `# timed-run: <id>` is one that run cannot take as written (it needs a key, Claude Code or an id the run prints), so it runs its scripted equivalent of that line instead; nothing else differs.

## 1. Install

Install the tarballs of a [GitHub release](https://github.com/clockgrove/assetgrove/releases), which a release run built and verified ([release.md](release.md)); they are the files npm serves as `@clockgrove/assetgrove@<version>` and `@clockgrove/assetgrove-godot@<version>`, and this page installs them as files so the timed run can time a release before it is published: download `clockgrove-assetgrove-0.3.5.tgz` and `clockgrove-assetgrove-godot-0.3.5.tgz` with their `.sha256` files into a folder `assetgrove-release` beside the game repository (`gh release download v0.3.5 --repo clockgrove/assetgrove --pattern 'clockgrove-assetgrove-0.3.5.tgz*' --pattern 'clockgrove-assetgrove-godot-0.3.5.tgz*'` in that folder), and check each with `sha256sum -c`. Then install both, keep the packages out of Git, and keep Godot from importing them:

```sh
npm install --save-dev ../assetgrove-release/clockgrove-assetgrove-0.3.5.tgz ../assetgrove-release/clockgrove-assetgrove-godot-0.3.5.tgz
echo "node_modules/" >> .gitignore
touch node_modules/.gdignore
```

`npx assetgrove` runs the installed CLI. The Godot pack is listed in the developer settings (step 4) as `@clockgrove/assetgrove-godot`.

## 2. Keys: register the server

Each step carries its id from the Claude Code recipe (`keyRecipe("claude-code")` in `src/keys.ts`, the same ids as [keys.md](keys.md) and [testing-hosts.md](testing-hosts.md)). A test checks that the ids here match the recipe. `init` returns the same steps, with your own config and state directories filled in.

- `key:claude-code.user-scope`: register the server at user scope, with the key in the server's env:

  ```sh
  claude mcp add --scope user --env AI_GATEWAY_API_KEY=<key> assetgrove -- node "$PWD/node_modules/@clockgrove/assetgrove/dist/cli.js" mcp # timed-run: register
  ```

- `key:claude-code.deny-read`: in `~/.claude/settings.json`, deny reads of `~/.claude.json`, the config directory and the state directory, in the tools and in the sandbox.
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

`init` writes the target profile (`.assetgrove/profile.json`), the style bible (`.assetgrove/art-direction/BIBLE.md`), the prompt template, the `art-direction` skill in `.claude/skills/` and `.agents/skills/`, Git LFS rules for the library's media and `.gitignore` rules for the output folders. It refuses a repository that tracks a key, and never writes a key, the settings file or a harness config. Running it again changes nothing. It returns the steps still to take, the questions to draft the bible with, the audio loudness question (`audio.loudness` has no default; init offers the EBU R128 reference of −23 LUFS and −1 dBTP and writes nothing), and where each route sends data (`providers`). Providers may retain what they receive.

## 4. Settings: caps and the provider's limit

The agent calls `settings_change` with the caps and your provider's limit; you confirm them in the form, or with `assetgrove confirm <id>` at a terminal. Only your confirmation writes the settings. Provider endpoints and roles, and the pack list, are hand edits ([settings.md](settings.md)): add `"extensions": ["@clockgrove/assetgrove-godot"]`. Then the agent shows whether each provider's limit is declared and verified:

```sh
npx assetgrove spend check
```

## 5. A first asset

Ask the agent for an asset. Straight after `init`, it describes one still, forecasts it for free, plans with `plan` and generates with `apply`, and hands you the run directory and candidate ids:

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

`pick` writes the file and its manifest with full provenance and review pending.

## 6. Commit, and open it in Godot

Commit it as any other change:

```sh
git add -A && git commit -m "Add the first asset"
```

Then have Godot import the project headless. Godot's exit code does not report an import error, so read its output: a line starting `ERROR:` (or `SCRIPT ERROR:`, `USER ERROR:` and the like) is one.

```sh
godot --headless --path . --import
```

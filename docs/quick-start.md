# Quick start

From nothing to a first committed asset in a Godot game, in Claude Code. Other harnesses use their own key recipe in [keys.md](keys.md). The README's [How it works](../README.md#how-it-works) defines the terms used here.

You need:

- Node 24 or later;
- Git with Git LFS;
- Godot 4.7.2 on your `PATH` as `godot`;
- a game repository with `project.godot` at its root;
- one provider key, with a spend limit set at the provider.

Run every command in the game repository, yourself or through the agent.

## 1. Install

Install a pinned version as a dev dependency; `<v>` is a version from [npm](https://www.npmjs.com/package/@clockgrove/assetgrove). Then keep the packages out of Git and out of Godot's import:

```sh
npm install -D --save-exact @clockgrove/assetgrove@<v> # timed-run: install
echo "node_modules/" >> .gitignore
touch node_modules/.gdignore
```

This page needs no pack. The optional Godot pack builds Godot resources for strips, tile sets, models and sounds; the [launch guide](launch-guide.md#1-versioned-source-everything-lives-in-the-games-repository) sets it up.

## 2. Keys: register the server

Each step carries its id from the Claude Code recipe; [keys.md](keys.md#claude-code) gives the exact rules. `init` returns the same steps with your directories filled in. `npx assetgrove settings path --json` prints them (`configDir`, `stateDir`).

- `key:claude-code.user-scope`: register the server at user scope, with the key in its env:

  ```sh
  claude mcp add --scope user --env AI_GATEWAY_API_KEY=<key> assetgrove -- node "$PWD/node_modules/@clockgrove/assetgrove/dist/cli.js" mcp # timed-run: register
  ```

- `key:claude-code.plugin-registered`: if a plugin registers the server, set its `sensitive` plugin option with `/plugin configure <plugin>` (closing `/plugin` runs `/reload-plugins`), or with `claude plugin configure <plugin>@<marketplace> --values-stdin`, then restart Claude Code.
- `key:claude-code.deny-read`: in `~/.claude/settings.json`, deny reads of `~/.claude.json`, the config directory and the state directory, in the tools and in the sandbox.
- `key:claude-code.deny-edit`: in the same file, deny edits to the config and state directories.
- `key:claude-code.no-provider-hosts`: keep the provider hosts out of the sandbox network allowlist.
- `key:claude-code.shell-env`: do not export the key from a shell profile the agent's shell reads.

Never put the key in the game repository or a project-scope `.mcp.json`.

## 3. doctor

Before `init`, check every prerequisite. It needs no profile, calls no model and spends nothing, and always exits 0:

```sh
npx assetgrove doctor --json
```

Fix every `prerequisites` entry with `blocks: "now"` before `init`; `fix` says how. An entry that blocks a pack or provider can wait for that feature.

Call the `doctor` tool from the agent before the first paid step: its `server` (`from: "server"`, `startedAt`, `version`) is the running server's own process, and `keys` says per configured provider whether that process sees its key (`keySeen`), never the value. The CLI's `doctor` says `from: "cli"`: it describes the shell's process, not the server's. A `keySeen: false` entry's `fix` names the harness's `plugin-registered` step and its reconnect.

## 4. init

Ask the agent to set up Assetgrove. It runs the `init` tool, the same as:

```sh
npx assetgrove init --directory . --profile-preset sprite-32 --style-preset cozy-storybook --world "My World" --json
git lfs install
```

Every option but `--directory` has a default: `--profile-preset sprite-32` (use `painted` for a world of painted stills and scenes), `--style-preset cozy-storybook` and `--world` the folder's name. The result's `defaults` lists each one init filled.

`init` writes:

| File                                 | Holds                                                        |
| ------------------------------------ | ------------------------------------------------------------ |
| `.assetgrove/profile.json`           | the target profile: frame size, where files go, the manifest |
| `.assetgrove/art-direction/BIBLE.md` | the style bible: the world's look, which every prompt uses   |
| `.assetgrove/prompts/default.md`     | the prompt template                                          |
| `.claude/skills/`, `.agents/skills/` | the `art-direction` skill                                    |
| `assets/source/.gitattributes`       | Git LFS rules for the library's media                        |
| `.gitignore`                         | rules for the output folders                                 |

It refuses a repository that tracks a key, and never writes a key, the settings or a harness config. It leaves identical files alone and refuses to overwrite a changed one without `--overwrite`.

It returns the steps still to take, questions to draft the bible with, and the `audio.loudness` question, which has no default. Its `providers` field says where each route sends data; providers may retain what they receive.

## 5. Settings: caps and the provider's limit

The developer settings are one file per user, outside every repository. Make its folder (`configDir`: `~/.config/assetgrove` by default, `%APPDATA%\assetgrove` on Windows):

```sh
mkdir -p ~/.config/assetgrove
```

The agent calls `settings_change` with the caps and your provider's limit. Only your confirmation writes them: in the form, or with `npx assetgrove confirm <id>`. It can also add a pack, such as search. Provider endpoints and roles are hand edits ([settings.md](settings.md)). Then check each provider's limit:

```sh
npx assetgrove spend check
```

## 6. A first asset

Ask the agent for an asset. It writes a spec, forecasts it for free (`--dry-run`), plans, generates with `apply`, and hands you the run directory and candidate ids. A still's `animationFamily` names its image, as `fern/idle.png`.

```sh
mkdir -p specs && echo '{ "kind": "still", "assetId": "fern", "animationFamily": "idle" }' > specs/fern.json
npx assetgrove plan --spec specs/fern.json --bible .assetgrove/art-direction/BIBLE.md --profile .assetgrove/profile.json --out .assetgrove/runs/fern-plan.json --dry-run
npx assetgrove plan --spec specs/fern.json --bible .assetgrove/art-direction/BIBLE.md --profile .assetgrove/profile.json --out .assetgrove/runs/fern-plan.json # timed-run: plan
npx assetgrove apply .assetgrove/runs/fern-plan.json # timed-run: apply
```

`plan` asks you to confirm the spend and compiles the prompts. `apply` generates exactly that plan and lists the candidates that passed QA. `stage`, sheets and 3D also need reference images of the subject and a `perspective` sample in the bible ([target-profile.md](target-profile.md#style-bible)).

Compare the candidates in the run directory's `contact.png` and pick one:

```sh
npx assetgrove pick --run .assetgrove/runs/<run> --candidate c1 --target . # timed-run: pick
```

`pick` writes the image, its manifest (the file your game reads), its provenance (model, prompt, cost) and its card (the asset's library page). Its review is pending until a person runs `npx assetgrove approve`. It warns that the content credentials use Assetgrove's local development certificate; name your own before release ([settings.md](settings.md#content-credentials)).

## 7. Open it in Godot, and commit

Import headless so the `.import` files are committed with the asset, and keep Godot's cache out of Git. Godot's exit code misses import errors: check its output for lines starting `ERROR:`, `SCRIPT ERROR:` or `USER ERROR:`.

```sh
echo ".godot/" >> .gitignore
godot --headless --path . --import
```

Then commit:

```sh
git add -A && git commit -m "Add the first asset"
```

# Quick start

From nothing to a first committed asset in a Godot game, in Claude Code. Other harnesses use their own key recipe in [keys.md](keys.md). The README's [What is in the box](../README.md#what-is-in-the-box) defines the terms.

You need:

- Node 26 or later;
- Git with Git LFS;
- Godot 4.7.2 on your `PATH` as `godot`;
- a game repository with `project.godot` at its root;
- for generation, a Vercel AI Gateway or OpenRouter key or a [Cloudflare AI Gateway](cloudflare.md) token and account ID, and a Tripo key for 3D, each with a provider-side spend limit.

Run every command in the game repository.

## 1. Install

Install a pinned version as a dev dependency; `<v>` is a version from [npm](https://www.npmjs.com/package/@clockgrove/assetgrove). Then keep the packages out of Git and Godot's import:

```sh
npm install -D --save-exact @clockgrove/assetgrove@<v> # timed-run: install
echo "node_modules/" >> .gitignore
touch node_modules/.gdignore
```

This page needs no pack; the optional Godot pack ([launch guide](launch-guide.md#1-versioned-source-everything-lives-in-the-games-repository)) builds Godot resources for strips, tile sets, models and sounds.

### Bring your own 3D model

Already made or bought a `.glb`? Skip the key and provider setup. For a two-metre door you modelled yourself, save `{"kind":"prop-3d","assetId":"door","heightM":2}` as `door.json`. In a new project, create the profile first.

```sh
npx assetgrove init --directory . --profile-preset model-3d # timed-run: own-profile
npx assetgrove stage-source --source door.glb --spec door.json --profile .assetgrove/profile.json --digital-source-type digitalCreation # timed-run: own-model
```

Review the turntable renders. If you want to keep it, use the run directory printed above in `npx assetgrove pick --run <run> --candidate c1 --target .`. For a purchased model, [declare its origin](sheet-import.md#supplier-terms) when staging. See [existing models](characters-3d.md#bring-in-an-existing-model) for characters and checks.

## 2. Keys: register the server

Each step carries its recipe id; [keys.md](keys.md#claude-code) gives the rules, and `init` returns them with your directories (`npx assetgrove settings path --json`) filled in.

- `key:claude-code.user-scope`: run in your terminal; it asks for each key without echo and registers the server. Then quit and start Claude Code again:

  ```sh
  npx assetgrove keys --harness claude-code --providers vercel-ai-gateway # timed-run: register
  ```

- `key:claude-code.plugin-registered`: for a plugin's server, set its `sensitive` option in `/plugin`; closing it reloads plugins.
- `key:claude-code.deny-read`: in `~/.claude/settings.json`, deny reads of `~/.claude.json` and the config and state directories, in the tools and the sandbox.
- `key:claude-code.deny-edit`: there, deny edits to those directories.
- `key:claude-code.no-provider-hosts`: keep the provider hosts out of the sandbox network allowlist.
- `key:claude-code.shell-env`: do not export the key from a shell profile the agent's shell reads.

Never put the key in the game repository or its `.mcp.json`.

## 3. doctor

Before `init`, check every prerequisite; it calls no model and spends nothing:

```sh
git lfs install
npx assetgrove doctor --json
```

Read `ready.now`. When false, doctor exits 2 and `ready.fixes` lists the steps in order. `later` can wait.

Before the first paid step, have the agent call `doctor`: `keySeen` says whether the server sees each key.

## 4. init

Ask the agent to set up Assetgrove; it runs the `init` tool, as:

```sh
npx assetgrove init --directory . --profile-preset sprite-32 --style-preset cozy-storybook --world "My World" --json
```

Every option but `--directory` has a default: `--profile-preset sprite-32` (`painted` for stills and scenes, `model-3d` for 3D models), `--style-preset cozy-storybook` and `--world` the folder's name; `defaults` lists those filled. Add `--real-subjects` for real pets or objects.

`init` writes:

| File                                 | Holds                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------- |
| `.assetgrove/profile.json`           | the target profile: frame size, where files go, the manifest              |
| `.assetgrove/art-direction/BIBLE.md` | the style bible: the world's look, which every prompt uses                |
| `.assetgrove/prompts/default.md`     | the prompt template                                                       |
| `.claude/skills/`, `.agents/skills/` | the `assetgrove`, `assetgrove-art-direction` and `assetgrove-make` skills |
| `assets/source/.gitattributes`       | Git LFS rules for the library's media                                     |
| `.gitignore`                         | rules for the output folders                                              |

It refuses a repository that tracks a key, and never writes a key, the settings or a harness config. Identical files stay; a changed one is refused without `--overwrite`. `--preview` writes nothing and lists it all.

It returns the steps still to take, the bible's questions and the `audio.loudness` question (no default). Its `providers` field gives each provider's sign-up and key pages and what it receives; providers may retain it. Reference images go metadata-free.

## 5. Settings: caps and the provider's limit

The developer settings are one file per user, outside every repository. Make its folder (`configDir`: `~/.config/assetgrove` by default, `%APPDATA%\assetgrove` on Windows):

```sh
mkdir -p ~/.config/assetgrove
```

The agent calls `settings_change` once with the caps and each provider's limit, under the ids `init` names (`vercel-ai-gateway`). Only your one confirmation writes them: the form, or `npx assetgrove confirm <id>`. It can also add a pack, such as Godot. Provider endpoints and roles are hand edits ([settings.md](settings.md)). Then check each provider's limit:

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

`pick` writes the image, its manifest (the file your game reads), its provenance (model, prompt, cost) and its card (the asset's library page). Its review is pending until a person runs `npx assetgrove approve`. Signing is off unless you configure a certificate and private key ([settings.md](settings.md#content-credentials)).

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

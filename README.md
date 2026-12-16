<img src="docs/img/icon.png" alt="Assetgrove logo: a palette cut from a log slice" width="96">

# Assetgrove

Assetgrove is a CLI and MCP server that makes game assets (stills, sprite strips, 3D models, sounds) with your own model keys. It checks candidates against your game's spec and writes the one a person picks into the game's repository, with its provenance. There is no hosted service: providers bill you directly, and a game never depends on Assetgrove at runtime.

## Try the sample library

<img src="docs/examples/sample-set/refs/robot-front.png" alt="The sample set's robot: a grey cartoon robot with a blue visor, front view" width="160">

The [sample set](docs/examples/sample-set/README.md) holds one finished asset of each kind, from a sound to a rigged 3D character. It needs only Node 22:

```sh
git clone https://github.com/clockgrove/assetgrove.git
cd assetgrove/docs/examples/sample-set
npx -y -p @clockgrove/assetgrove@latest assetgrove ls asset://assetgrove-sample-set/ --target .
```

```text
asset://assetgrove-sample-set/by-kind/
...
asset://assetgrove-sample-set/crate/  pending
asset://assetgrove-sample-set/robot/  pending
```

`pending` means picked, not yet approved by a person. Listing reads only text records; to open the media, run `git lfs pull` with [Git LFS](https://git-lfs.com) installed.

## How it works

- **Three files in the game repository describe a request.** The asset spec names one asset. The style bible (`BIBLE.md`) holds the world's look. The target profile holds frame size, file locations and the manifest template ([target-profile.md](docs/target-profile.md)).
- **One file outside every repository holds the money rules.** The developer settings name providers, routes, caps and each provider's declared limit ([settings.md](docs/settings.md)).
- **A run is one request's directory under `.assetgrove/runs/`.** Models propose candidates, post-processing brings each to spec, and deterministic QA drops failures. A model-backed check filters only once measured against labels ([why](docs/decisions.md#model-backed-checks-advisory-at-01)).
- **Spend is bounded before it happens.** By default a person confirms each paid run. A call that would pass a cap is refused (exit 3). The provider's limit is the hard one ([caps](docs/settings.md#caps-and-ledger)).
- **A person picks and approves.** `delegation` can let an agent pick or confirm spend, never approve ([delegation](docs/settings.md#delegation)).
- **Agents drive it through MCP.** After step 1 below, `npx assetgrove mcp` serves every command but `confirm` as a tool; without an install, run `npx -y -p @clockgrove/assetgrove@<v> assetgrove mcp`. `npx skills add clockgrove/assetgrove` installs the agent skill, or copy `skills/assetgrove/` into `.claude/skills/` or `.agents/skills/`. Decide on the [exit code](skills/assetgrove/SKILL.md#exit-codes), never the message. An agent leading someone new follows [first-run.md](skills/assetgrove/references/first-run.md).

## Quick start

In a game's Git repository, with Node 22 and Git LFS. Steps 1–5 spend nothing and need no key; step 6 needs one. For Claude Code, see [quick-start.md](docs/quick-start.md).

**1. Install** a pinned version (`<v>` from [npm](https://www.npmjs.com/package/@clockgrove/assetgrove)):

```sh
npm install -D --save-exact @clockgrove/assetgrove@<v>
echo "node_modules/" >> .gitignore
```

**2. Declare your provider's limit**, here a [Vercel AI Gateway](https://vercel.com/docs/ai-gateway) key's budget. `settings change` exits 8 and prints the `confirm` line that writes the developer settings ([who writes them](docs/settings.md#who-writes-the-file)); repeat `--limit` per provider:

```sh
npx assetgrove settings change --limit provider=vercel-ai-gateway,kind=key-budget,usd=20,period=monthly
npx assetgrove confirm <id>
```

`npx assetgrove settings check` then reports `limit declared` for `vercel-ai-gateway`, the id agents pass to `settings_change`.

**3. Run `doctor`**; when `ready.now` is false it exits 2 and `ready.fixes` lists the steps:

```sh
git lfs install
npx assetgrove doctor --json
```

**4. Set up the repository:**

```sh
npx assetgrove init --directory . --profile-preset sprite-32 --style-preset cozy-storybook --world "My World"
```

`init` writes the profile, a starter bible and Git LFS rules, and lists what is left.

**5. Forecast without a key.** Dry-run one asset's plan:

```sh
mkdir -p specs && echo '{ "kind": "still", "assetId": "fern", "animationFamily": "idle" }' > specs/fern.json
npx assetgrove plan --spec specs/fern.json --bible .assetgrove/art-direction/BIBLE.md \
  --profile .assetgrove/profile.json --out .assetgrove/runs/fern-plan.json --dry-run
```

It prints the forecast and spend left, and writes no plan file. Behind a proxy or custom CA, it exits 2 naming the variable (`HTTPS_PROXY`, `NODE_EXTRA_CA_CERTS`): unset it or allow it once through `settings_change` ([environment](docs/settings.md#environment)).

**6. Generate with a provider key (paid)**, never in a file, read without echo:

```sh
read -rs VERCEL_AI_GATEWAY_API_KEY && export VERCEL_AI_GATEWAY_API_KEY
npx assetgrove plan --spec specs/fern.json --bible .assetgrove/art-direction/BIBLE.md \
  --profile .assetgrove/profile.json --out .assetgrove/runs/fern-plan.json
npx assetgrove apply .assetgrove/runs/fern-plan.json
```

`plan` asks you to confirm the spend; `apply` lists the candidates that passed QA. Compare them in the run's `contact.png`.

**7. Pick one**, then commit what it writes:

```sh
npx assetgrove pick --run .assetgrove/runs/<run> --candidate c1 --target .
```

`pick` writes the asset, your manifest, a provenance record and a library card. Its review stays pending until a person runs `approve` ([review records](docs/library.md#review-records)). `npx assetgrove --help` lists every command; the [command reference](skills/assetgrove/references/commands.md) details them.

## Where to go next

- [quick-start.md](docs/quick-start.md): a first asset through Claude Code.
- [launch-guide.md](docs/launch-guide.md): mixed-origin art to a reviewed set in Godot.
- [settings.md](docs/settings.md), [keys.md](docs/keys.md): providers, caps, keys.
- [handoff.md](docs/handoff.md): engine presets and atlases.
- [extensions.md](docs/extensions.md): writing a pack.
- [All docs](docs/README.md).

## Get help

[Report a bug](https://github.com/clockgrove/assetgrove/issues/new?template=bug.yml), [request a feature](https://github.com/clockgrove/assetgrove/issues/new?template=feature.yml), or ask in [Discussions](https://github.com/clockgrove/assetgrove/discussions). Report a vulnerability [privately](SECURITY.md). Developing: [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE).

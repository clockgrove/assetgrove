<img src="docs/img/icon.png" alt="Assetgrove logo: a palette cut from a log slice" width="96">

# Assetgrove

Assetgrove is a CLI and MCP server that makes game assets (stills, sprite strips, 3D models, sounds) with your own model keys. It checks candidates against your game's spec and writes the one a person picks into the game's repository, with its provenance. There is no hosted service: providers bill you directly, and a game never depends on Assetgrove at runtime.

## How it works

- **Three files in the game repository describe a request.** The asset spec names one asset. The style bible (`BIBLE.md`) holds the world's look. The target profile holds the game's side: frame size, where files go, the manifest template ([target-profile.md](docs/target-profile.md)).
- **One file outside every repository holds the money rules.** The developer settings name providers, routes, caps and each provider's declared limit ([settings.md](docs/settings.md)).
- **A run is one request's directory under `.assetgrove/runs/`.** Models propose candidates, post-processing brings each to spec, and deterministic QA drops failures. A model-backed check filters only once measured against labels; otherwise it is recorded ([why](docs/decisions.md#model-backed-checks-advisory-at-01)).
- **Spend is bounded before it happens.** By default a person confirms each paid run. A call that would pass a cap is refused (exit 3). The provider's limit is the hard one ([caps](docs/settings.md#caps-and-ledger)).
- **A person picks and approves.** `pick` writes the candidate, your manifest, a provenance record and a library card, pending review until `approve`. `delegation` can let an agent pick or confirm spend, never approve ([delegation](docs/settings.md#delegation)).
- **Agents drive it through MCP.** `npx assetgrove mcp` serves every command but `confirm` as a tool. `npx skills add clockgrove/assetgrove` installs the agent skill, or copy `skills/assetgrove/` into `.claude/skills/` or `.agents/skills/`. Decide on the [exit code](skills/assetgrove/SKILL.md#exit-codes), never the message.

## Quick start

At a terminal, in a game's Git repository, with Node 24 and Git LFS. Steps 1–4 are free. Through Claude Code, follow [quick-start.md](docs/quick-start.md) instead.

**1. Install** a pinned version (`<v>` from [npm](https://www.npmjs.com/package/@clockgrove/assetgrove)):

```sh
npm install -D --save-exact @clockgrove/assetgrove@<v>
echo "node_modules/" >> .gitignore
```

**2. Write the developer settings** at the path `npx assetgrove settings path` prints, after making its folder (`mkdir -p ~/.config/assetgrove` by default). This one declares your [Vercel AI Gateway](https://vercel.com/docs/ai-gateway) limit:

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

`npx assetgrove settings check` then reports `limit declared` for `gateway`.

**3. Set up the repository:**

```sh
npx assetgrove init --directory . --profile-preset sprite-32 --style-preset cozy-storybook --world "My World"
git lfs install
```

`init` writes the profile, a starter bible and Git LFS rules, and lists what is left.

**4. Describe one asset and forecast it:**

```sh
mkdir -p specs && echo '{ "kind": "still", "assetId": "fern", "animationFamily": "idle" }' > specs/fern.json
npx assetgrove plan --spec specs/fern.json --bible .assetgrove/art-direction/BIBLE.md \
  --profile .assetgrove/profile.json --out .assetgrove/runs/fern-plan.json --dry-run
```

It prints the forecast and the spend left under each cap, and writes nothing.

**5. Generate (paid)**, with the key never in a file:

```sh
export AI_GATEWAY_API_KEY=...
npx assetgrove plan --spec specs/fern.json --bible .assetgrove/art-direction/BIBLE.md \
  --profile .assetgrove/profile.json --out .assetgrove/runs/fern-plan.json
npx assetgrove apply .assetgrove/runs/fern-plan.json
```

`plan` asks you to confirm the spend; `apply` lists the candidates that passed QA. Compare them in the run directory's `contact.png`.

**6. Pick one**, then commit what it writes:

```sh
npx assetgrove pick --run .assetgrove/runs/<run> --candidate c1 --target .
```

`npx assetgrove --help` lists every command; the [command reference](skills/assetgrove/references/commands.md) details each.

## Where to go next

- [launch-guide.md](docs/launch-guide.md): mixed-origin art to a reviewed set in Godot.
- [quick-start.md](docs/quick-start.md): a first asset through Claude Code.
- [keys.md](docs/keys.md): keeping keys from the agent.
- [testing-hosts.md](docs/testing-hosts.md): the MCP server checked per harness.
- [settings.md](docs/settings.md): providers, routes, caps, limits.
- [models.md](docs/models.md): default routes, local-only setup.
- [target-profile.md](docs/target-profile.md): spec, style bible, target profile.
- [generation-knobs.md](docs/generation-knobs.md): options that steer a run.
- [style-references.md](docs/style-references.md): your art steering new images.
- [prompt-policy.md](docs/prompt-policy.md): refused prompts.
- [turnaround.md](docs/turnaround.md): turnarounds from photos.
- [sheet-import.md](docs/sheet-import.md): art you already have.
- [animation.md](docs/animation.md): strips and animation QA.
- [rendered-sprites.md](docs/rendered-sprites.md): sprites from a `.glb`.
- [props-3d.md](docs/props-3d.md): static 3D props.
- [characters-3d.md](docs/characters-3d.md): rigged, animated 3D characters.
- [look-dev.md](docs/look-dev.md): refining a 3D character.
- [materials.md](docs/materials.md): material maps.
- [audio.md](docs/audio.md): sound.
- [transform.md](docs/transform.md): local image and audio operations.
- [handoff.md](docs/handoff.md): engine presets and atlases.
- [library.md](docs/library.md): browsing and reviewing assets.
- [storage.md](docs/storage.md): storage levels.
- [disclosure.md](docs/disclosure.md): AI marks and disclosure.
- [extensions.md](docs/extensions.md): writing a pack.
- [local-style.md](docs/local-style.md): an example pack running your own image graph.
- [decisions.md](docs/decisions.md): decisions and their reasons.
- [release.md](docs/release.md): how versions ship.
- [examples/launch](docs/examples/launch/README.md): the launch guide's files.
- [examples/sample-set](docs/examples/sample-set/README.md): one finished asset per kind.
- [examples/rig](docs/examples/rig/README.md): quadruped skeleton templates.
- [Godot pack](packages/assetgrove-godot/README.md): Godot resources from picked assets.
- [Tiles pack](packages/assetgrove-tiles/README.md): tile sheets.
- [Icons pack](packages/assetgrove-icons/README.md): icon families.
- [Search pack](packages/assetgrove-search/README.md): finding assets you have.
- [CONTRIBUTING.md](CONTRIBUTING.md): issues, questions, development.
- [SECURITY.md](SECURITY.md): reporting vulnerabilities.

## License

[MIT](LICENSE).

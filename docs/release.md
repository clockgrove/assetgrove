# Release

Core is published to npm as `@clockgrove/assetgrove`, and each pack under its own name: `@clockgrove/assetgrove-godot`, `-icons` and `-tiles`. The library `@clockgrove/assetgrove-make` is released with them. The release workflow (`release.yml`) builds, verifies and attests each tarball; the owner approves publishing those exact tarballs. The decisions are under [Packaging](decisions/tooling.md#packaging).

## Before release

Run `pnpm check:models` against the live pages before dispatch. The release plan repeats it before publishing. Pull requests use recorded excerpts only. The command lists models from routes, pricing and local settings. It fails on shutdowns through the next 180 days (OpenAI and Google), unreadable pages and missing Vercel or OpenRouter listings. OpenRouter omits speech and video models.

Check the remaining providers by hand for retirement notices and replacements before each release:
[Anthropic](https://platform.claude.com/docs/en/about-claude/model-deprecations),
[Perplexity](https://docs.perplexity.ai/changelog),
[Tripo](https://developers.tripo3d.ai/en/docs/changelog),
[Kling](https://kling.ai/document-api/updates/api),
[Stability](https://docs.stability.ai/release-notes),
[Bria](https://docs.bria.ai),
[ElevenLabs](https://elevenlabs.io/docs/overview/models) and
[Black Forest Labs](https://docs.bfl.ai).

## Packs

A pack is a directory under `packages/` whose `package.json` has an `assetgrove` field. `scripts/packs.ts` lists them. CI, release and the gate read that list, so a new pack needs no edit to any of them.

A library is a directory under `packages/` with `publishConfig` and no `assetgrove` field. It builds from core's source with the root's dependencies, so it has no lockfile and no CI leg. Its `test/package.test.ts` installs the tarball with npm and imports it.

- **CI** (`ci.yml`): one `pack (<directory>, <system>)` leg per pack and system runs the pack's `pnpm check` and `pnpm test` ([which per change](#the-release-suite)). The required `ci` check needs every leg.
- **Packing**: core ships `dist/`, `skills/`, `policy/` and `rig/`. A pack's `prepack` compiles `src/` to `dist/`, since Node does not strip types under `node_modules`. Its tarball holds only `package.json`, `README.md`, `LICENSE`, `dist/` and `skills/`, with `assetgrove.entry` under `./dist/`. Each package's `prepack` runs `scripts/release-check.ts` after the build, so `pnpm pack` fails on a missing field, a description over 120 characters, a relative README link, a test, fixture or source-map file in the tarball, or a `publint` error.
- **Tests**: each package's `test/package.test.ts` checks that listing and imports the packed entry with type stripping off. Core's tests the tarball `ASSETGROVE_TEST_TARBALL` names, a pack's the tarball in its `out/`; each packs fresh otherwise.
- **Gate**: `package` checks every pack's `package.json`, `skill-install` installs each pack's skill, and `ci-main` requires every pack's leg.

## What the release workflow does

`release.yml` runs only when dispatched on `main`.

| Job             | What                                                                                                                                                                                                                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `plan`          | `node scripts/packs.ts release`: every pack and library whose `name@version` is not on the registry, and core unless its version is published while a pack is listed.                                                                                                                                              |
| `pack`          | Per package: refuse a version on the registry (and, for core, an existing tag `v<version>`). Then `pnpm pack` once (its `prepack` runs `scripts/release-check.ts`, which fails the job on any problem above), record the sha256, `npm publish --dry-run`, attest, and upload the artifact `<directory>-<version>`. |
| `verify`        | Installs and runs each tarball on Linux, macOS and Windows with `test/package.test.ts`.                                                                                                                                                                                                                            |
| `release-suite` | Runs [the release suite](#the-release-suite).                                                                                                                                                                                                                                                                      |
| `quick-start`   | Runs [the timed quick start](#the-timed-quick-start).                                                                                                                                                                                                                                                              |
| `publish`       | Only with `publish=true`, after `verify` and the release suite, for packages already on the registry. It waits for the owner's approval in the `npm-release` environment, then publishes through npm trusted publishing: no npm token, with provenance.                                                            |

`github-release.yml`, dispatched with a successful `release.yml` run's id, makes the GitHub Release `v<version>` (core's version) from that run. It checks and attaches the run's tarballs with their `.sha256` and attestation files. It tags the run's commit and marks the Release latest. Its notes give the npm install line when every tarball is on npm; from 1.0.0 on, it refuses otherwise. GitHub refuses the workflow's token a tag at a commit that changes a workflow file. The run then prints the `gh` commands that make the same Release by hand.

### A release

1. On `main`, raise `version` in every `package.json` and `metadata.version` in `skills/assetgrove/SKILL.md`, and each pack's peer range on core to `^<version>`. When the minor version changes, raise the example pack's (`examples/assetgrove-local-style`) range too.
2. `gh workflow run release.yml -f publish=true`. Approve the publish in the `npm-release` environment.
3. When the run succeeds: `gh workflow run github-release.yml -f run_id=<its run id>`.

Trusted publishing needs the package to exist. So a new pack's first version is published by hand from the verified tarball, then trusted once: `npm trust github <name> --file release.yml --repo clockgrove/assetgrove --env npm-release --allow-publish`. Both need the owner's npm login.

A version on npm cannot be published again. If a release shows a fault, fix it on `main`, raise the version and release again; `npm deprecate <name>@<version> "<reason>"` marks the bad one.

## The release suite

A change (pull request and merge queue) runs on Linux only:

- `pnpm check`, and the change suite (`pnpm test`) in four shards.
- Each pack's `pnpm check` when the change touches the pack, or what it reads of core and the repository (`touched`).
- Each pack's `pnpm test` (and the Godot setup) only when the change edits the pack's directory, `pnpm-lock.yaml`, `pnpm-workspace.yaml` or the root `package.json` (`tested`).

`node scripts/packs.ts list <base>` gives `touched` and `tested` for each pack. A push to `main` runs no tests.

The release suite (`release-suite.yml`) calls `ci.yml` with `full: true`. It runs both suites (`pnpm test:all`) and every pack leg on Linux, macOS and Windows. It also runs the REUSE licence lint. It runs in every release run, weekly, and on `gh workflow run release-suite.yml`. A core test file's folder puts it in a suite ([AGENTS.md](../AGENTS.md#tests)).

The Three.js load test (`test/release/three-load.test.ts`) loads a synthetic hand-off with Three.js's own loaders. It holds a meshopt and KTX2 `.glb`, an atlas with PNG and KTX2 pages, a sprite strip and audio. `gh workflow run release-suite.yml -f three-handoff=<dir>` also loads a hand-off directory of the checkout (`ASSETGROVE_THREE_HANDOFF`). Locally, `node scripts/three-load.ts <dir>` prints one line per item and exits 1 when any fails. `test/release/threejs-guide.test.ts` runs the calls of [threejs.md](threejs.md) on a picked character.

## A release candidate

A release candidate is a pre-release version such as `1.0.0-rc.1`. Raise core and every pack to it, each pack's peer range on core `^1.0.0-rc.1`, and release it as any other version. `release.yml` publishes it under npm's `latest` dist-tag, like every version, so a plain `npm install @clockgrove/assetgrove` gets it, and `next` names it too. Trusted publishing cannot move another tag, so after the publish the owner points `next` at it for core and every pack: `npm dist-tag add @clockgrove/<name>@<version> next`, one npm 2FA approval each. `github-release.yml` marks its Release a pre-release. A candidate need not pass `pnpm gate`.

## 1.0.0

1.0.0 ships once `pnpm gate` reports every entry but `publish` as `pass` on the commit ([the 1.0 gate](#the-10-gate)):

1. Raise core and every pack to `1.0.0` as in [a release](#a-release), each pack's peer range on core `^1.0.0`. In the same change, the README drops its release-candidate note, and `SECURITY.md`'s supported versions become the latest 1.x release. `CONTRIBUTING.md` keeps outside pull requests closed: issues come through the forms.
2. Dispatch `release.yml` with publish; this run is the gate's `release-verify`. Approve the publish.
3. Check: `npm view <name>@1.0.0 version dist-tags` shows `latest: 1.0.0` for every package, and `npx @clockgrove/assetgrove@1.0.0 --help --json` prints `"ok": true`.
4. Dispatch `github-release.yml` with the run's id. It tags `v1.0.0`, so a later `release.yml` refuses this version.

## The 1.0 gate

`pnpm gate` checks the 1.0 exit on the checked-out commit; `pnpm gate --json` prints the same report. Each entry has a status: `pass`, `fail`, `missing`, `pending` or `owed`. It exits 0 when every entry but `publish` passes. `scripts/gate-entries.json` lists the entries with their titles and the evidence each needs.

| Kind         | Entries                                                         | How it is read                                                                                                                             |
| ------------ | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| automated    | `check`, `test`, `skill-install`, `package`, `ci-main`          | Run on the clean working tree; `ci-main` reads the commit's `ci.yml` merge-queue run.                                                      |
| dispatch     | `release-suite`, `quick-start`, `real-checks`, `release-verify` | The latest successful run of its workflow on the commit, by one `gh api` call. Dispatch each with `gh workflow run <workflow> --ref main`. |
| evidence     | `sample-set`, `confirmations`                                   | [The evidence file](#the-evidence-file); a missing file or record is `owed`.                                                               |
| manual-owner | `publish`                                                       | The owner approves the 1.0.0 publish.                                                                                                      |

`package` fails until every package is at `1.0.0`.

### The evidence file

The owner's agent records the evidence in a JSON file outside the repository, named by `ASSETGROVE_GATE_EVIDENCE`. The gate validates it with zod (`EvidenceFile` in `scripts/gate.ts`); a file that does not match fails every evidence entry.

- `format`: `"assetgrove-gate-evidence/1"`.
- `entries`: records by entry id. Each has `commits` (40-character shas of the release candidate) and may have `runs` (run ids).
- `sample-set`: `runs`, and `samples.<item>.<engine>` set to `"loaded"` or `"failed"`. The items are `static-prop`, `character` (rigged and animated), `sprite-strip`, `tile-set` and `sound`; the engines `godot` and `threejs`. It passes when every item loaded in both.
- `confirmations`: `local` and `remote`, each `{ "run", "method" }` with the method its confirmation record names: `elicitation`, `tty`, `terminal` or `headless`. It passes when both are recorded and neither is `headless`. A `delegated` pick is not evidence: the entry proves that a person confirms.

A synthetic example:

```json
{
  "format": "assetgrove-gate-evidence/1",
  "entries": {
    "sample-set": {
      "commits": ["2222222222222222222222222222222222222222"],
      "runs": ["run-0001", "run-0002"],
      "samples": {
        "static-prop": { "godot": "loaded", "threejs": "loaded" },
        "character": { "godot": "loaded", "threejs": "loaded" },
        "sprite-strip": { "godot": "loaded", "threejs": "loaded" },
        "tile-set": { "godot": "loaded", "threejs": "loaded" },
        "sound": { "godot": "loaded", "threejs": "loaded" }
      }
    },
    "confirmations": {
      "commits": ["2222222222222222222222222222222222222222"],
      "confirmations": {
        "local": { "run": "run-0003", "method": "elicitation" },
        "remote": { "run": "run-0004", "method": "elicitation" }
      }
    }
  }
}
```

## The timed quick start

The bar is a first committed asset in 10 minutes (`BAR_MS` in `scripts/quick-start.ts`). `quick-start.yml` runs in every `release.yml` run and when dispatched. On a clean Linux runner it packs core and the Godot pack, puts Godot 4.7.2 on `PATH`, and runs `node scripts/quick-start.ts --release <dir>`.

The script lays out what [quick-start.md](quick-start.md) lists under "You need": a fresh home folder, a Godot game repository, and core's tarball in `assetgrove-release/` beside it. It writes developer settings outside the repository, with `headless.operator`, the scripted provider and the approval of `scripts/quick-start-provider.mjs`. Then it runs every line of the quick start's shell blocks in order, from the install to the commit.

A line ending in `# timed-run: <id>` runs `MARKS[id]` in `scripts/quick-start.ts` instead: `install` installs the release tarball, `own-profile` and `own-model` run in a project of their own on a door the run makes, and `register`, `plan`, `apply` and `pick` stand in for steps that need a key, Claude Code or a run id. A marker with no entry, or an entry no line carries, fails the run; `test/release/quick-start.test.ts` checks both.

The job fails when a command exits non-zero, prints a Godot error line, or the first command to the commit takes over the bar.

The run's artifact `quick-start-timing` holds `quick-start-timing.json`:

| Field                             | What                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------- |
| `toCommitMs`                      | Wall time from the first command to the commit, against `bar.ms`.               |
| `providerWaitMs`, `providerShare` | Time waiting on the scripted provider in that span, and its share.              |
| `commands`                        | Each command's time, provider time, exit code and, for a marked line, what ran. |
| `passed`, `failure`               | The verdict.                                                                    |
| `realProvider`                    | A note: a real provider's generation time is not in the bar.                    |

### A release's tarballs, before npm has them

To try a release before it is on npm, download its [GitHub release](https://github.com/clockgrove/assetgrove/releases)'s tarballs beside the game repository and check them:

```sh
gh release download v<v> --repo clockgrove/assetgrove --pattern 'clockgrove-assetgrove-<v>.tgz*' --pattern 'clockgrove-assetgrove-godot-<v>.tgz*'
sha256sum -c clockgrove-assetgrove-<v>.tgz.sha256 clockgrove-assetgrove-godot-<v>.tgz.sha256
```

On macOS, use `shasum -a 256 -c`. Then, in the game repository, `npm install -D ../<folder>/clockgrove-assetgrove-<v>.tgz ../<folder>/clockgrove-assetgrove-godot-<v>.tgz`. The `file:` dependency this records resolves on this machine only: install from npm before committing.

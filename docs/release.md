# Release

Assetgrove is published to npm as `@clockgrove/assetgrove`, and each of its packs under its own name (the optional search as `@clockgrove/assetgrove-search`, the Godot pack as `@clockgrove/assetgrove-godot`, the icons pack as `@clockgrove/assetgrove-icons` and the tiles pack as `@clockgrove/assetgrove-tiles`). The release workflow (`release.yml`) builds, verifies and attests each tarball; the owner publishes those exact tarballs. Versions are 0.x until 1.0.0. Its decisions are under [Packaging](decisions.md#packaging).

## Packs

A pack is a directory under `packages/` whose `package.json` has an `assetgrove` field. `scripts/packs.ts` lists them, and CI, release and the gate read that list; none of them names a pack, so a new pack gets its CI legs, its release and its gate entries with no edit to any of them.

- **CI** (`ci.yml`): the `packs` job lists the packs, and the `pack` job runs one leg per pack and system, named `pack (<directory>, <system>)`. A leg installs core's and the pack's locked dependencies and runs the pack's `pnpm check` and `pnpm test`; [The release suite](#the-release-suite) says which run per change and which per release. The required `ci` check needs every leg.
- **Release**: below. A pack ships `dist/` (and `skills/` when it has a skill) and has its own `test/package.test.ts`, which tests the released tarball when verify has put it in the pack's `out/`, and otherwise packs fresh.
- **Packing**: core ships `dist/`, `skills/` and `policy/`. Each pack's `prepack` compiles `src/` to `dist/` (Node does not strip types under `node_modules`; the Godot pack also copies its build script `src/build.gd` there), so its tarball holds only `package.json`, `README.md`, `LICENSE`, `dist/` and `skills/`, with `assetgrove.entry` under `./dist/`. Its `test/package.test.ts` checks that listing and imports the packed entry with type stripping off, from a fresh pack or from the released tarball in `out/`.
- **Gate**: the `package` entry checks every pack's `package.json`, the `skill-install` entry installs each pack's skill (named by its `skills/<dir>/SKILL.md`), and `ci-main` requires every pack's leg on each system its `packSystems` lists.

## What the release workflow does

The workflow is dispatched by hand on `main`; nothing triggers it otherwise.

- **plan** lists what to release with `node scripts/packs.ts release`: every pack whose `name@version` is not yet on the registry (its version changed since it was last published), and core unless its `name@version` is already there while a pack is listed. A pack already published at its version is left out, and a pack released on its own goes through **verify** and **publish** without core. With no pack to release, core stays on the list, and its refusal of a published version stops the run.
- **pack**, once per package on that list, with the same steps for core and each pack: it packs the package once with `pnpm pack` in its directory, records the tarball's sha256, runs `npm publish --dry-run` and refuses a version that already exists (and, for core, a Git tag `v<version>`). It attests the tarball and uploads the tarball, its `.sha256` and its attestation as the artifact `<directory>-<version>` (`assetgrove-<version>` for core).
- **verify** installs and runs each tarball on Linux, macOS and Windows with `ASSETGROVE_TEST_TARBALL=<tgz> node --test test/package.test.ts` in the package's directory, the tarball downloaded into its `out/`: core's test reads the variable, a pack's reads `out/`.
- **publish** runs only when the dispatch asks to publish, once for each package on the list that is already on the registry. It needs the `npm-release` environment, whose only reviewer is the owner (GitHub's mobile app shows the approval request), and publishes the verified tarball through npm trusted publishing: each package on npmjs.com trusts this repository's `release.yml` in the `npm-release` environment, so the run publishes with its own OIDC identity, npm adds provenance, and no npm token exists.

- **quick-start** times [the quick start](#the-timed-quick-start) from core's tarball, on every run.

## GitHub Releases

Every version is published to npm and gets a GitHub Release, tagged `v<version>`. Versions are 0.x until 1.0.0.

`github-release.yml`, dispatched by hand on `main` with a `release.yml` run's id, makes the Release from that run. The run must have succeeded on `main` and include core's tarball, and the version is core's. The workflow attaches the run's tarballs with their `.sha256` and attestation files, checking each hash first, so the files on the Release are the ones the run verified. Its notes link the run, and GitHub's generated list of merged pull requests follows. It tags the run's commit, or uses the tag if it already points there, and marks the Release latest. Its notes give the npm install line when every attached tarball's `name@version` is on npm; from 1.0.0 on it is refused otherwise. So it runs after the publish. GitHub refuses the workflow's own token a tag at a commit that changes a workflow file. The run then fails and prints the `gh` commands that make the same Release by hand from the same verified files.

### A 0.x release

1. On `main`, raise `version` in every `package.json` (core's and each pack's) to the new version, and each pack's peer range on core to `^<version>`, the example pack's (`examples/assetgrove-local-style`) too when the minor version changes.
2. Dispatch `release.yml` with publish: `gh workflow run release.yml -f publish=true`. Once **verify** and the release suite pass, **publish** waits for the owner's approval in the `npm-release` environment, then publishes each tarball.
3. When the run succeeds, dispatch the Release: `gh workflow run github-release.yml -f run_id=<its run id>`.

A new package does not exist on the registry before its first version, and trusted publishing attaches only to a package that exists. So a new pack's first version is published by hand from the verified tarball, once, and then trusted, also once: `npm trust github <name> --file release.yml --repo clockgrove/assetgrove --env npm-release --allow-publish`. Both need the owner's npm login, which asks the owner to approve in a browser.

## The release suite

A change (pull request and merge queue, `ci.yml`) runs on Linux only what has caught real problems per change:

- `pnpm check`, and the change suite (`pnpm test`) in four shards.
- For each pack, its `pnpm check` when the change touches the pack, core's `src/`, the root manifests, or a file outside the pack that its sources reach by a relative path (`touched`). A core change that breaks a pack fails the pack's check.
- Its `pnpm test` (and, for the Godot pack, the Godot setup) only when the change edits the pack's own directory, `pnpm-lock.yaml`, `pnpm-workspace.yaml` or the root `package.json` (`tested`), so dependency updates are still tested. A pack's tests have caught real problems only on changes that edited the pack; on other changes their failures were flakes. `node scripts/packs.ts list <base>` gives both decisions for each pack.

The release suite (`release-suite.yml`) runs everything else, by calling `ci.yml` with `full: true`: its test legs run both suites (`pnpm test:all`: the change suite and the release files under `test/release/`) on Linux, macOS and Windows; every pack leg runs its check and its tests on all three; the search bench (`search-bench`, the labelled library with the real SigLIP2 model, 10 to 12 minutes) runs and saves its cache; and the REUSE licence lint (`reuse`) runs. The suite fails when any of them fails. These are slow and have not caught a problem per change that the per-change checks missed, so a change does not wait for them. `test/suites.json` lists every core test file under `test/` with its suite, and gives each change file its reason (see AGENTS.md, Tests). The release suite runs as part of every release run, which publishes only after it passes, plus weekly and when dispatched: `gh workflow run release-suite.yml`.

Among the release files, the Three.js load test (`test/release/three-load.test.ts`) loads a synthetic hand-off, made by the hand-off code, with Three.js's own loaders: a meshopt and KTX2 `.glb`, an atlas index with its PNG and KTX2 pages, a sprite strip and audio, each one decoded. A dispatched run can point it at any hand-off directory in the checkout, such as the 1.0 gate's sample set: `gh workflow run release-suite.yml -f three-handoff=<dir>`, which it loads as well (`ASSETGROVE_THREE_HANDOFF`). Locally, `node scripts/three-load.ts <dir>` prints one line per item and exits 1 when any fails.

## 1.0.0

1.0.0 ships as any version does, once `pnpm gate` reports every entry but `publish` as `pass` on the commit to release ([the 1.0 gate](#the-10-gate)):

1. Raise core and every pack to `1.0.0` on `main` as in [a 0.x release](#a-0x-release), step 1, with each pack's peer range on core `^1.0.0`.
2. Dispatch `release.yml` with publish. Its `release-verify` gate entry is this run. The owner approves the publish in the `npm-release` environment.
3. Check the registry: `npm view <name>@1.0.0 version dist-tags` shows `1.0.0` and `latest: 1.0.0` for core and every pack, and `npx @clockgrove/assetgrove@1.0.0 --help --json` prints a document with `"ok": true`.
4. Dispatch `github-release.yml` with the run's id. It tags `v1.0.0` at the commit the run built, so the next **verify** refuses to rebuild this version.

A version on npm cannot be published again. If a step after 2 shows a fault, fix it on `main`, raise the version and release again; `npm deprecate <name>@<version> "<reason>"` marks the bad one.

## The 1.0 gate

The gate wants core and every pack at `1.0.0`, each pack's peer range on core `^1.0.0`. While they are at 0.x its `package` entry fails, as it should: they are raised for the 1.0 release ([1.0.0](#100)). `pnpm gate` checks the [1.0 exit](PRD.md#success-measures-and-the-10-exit) on the checked-out commit and `pnpm gate --json` prints the same report: each entry's kind, its status (`pass`, `fail`, `missing`, `pending` or `owed`) and, for each entry that is not automated, the evidence it needs. It exits 0 when every entry but `publish` passes. The entries are in `scripts/gate-entries.json`.

- **Automated**, checked on the working tree, which must be clean: `check`, `test` (the change suite), `skill-install` (the gate installs `assetgrove` and every pack's skill with `npx skills add` from the repository into a temporary folder and checks every file arrived), `core-without-search` (the packed core, installed alone, passes `test/package.test.ts` and its `find` exits 2 `extension_unavailable`), and `package` (every `package.json` at `1.0.0`, shipping what [Packs](#packs) says). `ci-main` reads GitHub instead: the `ci.yml` merge-queue run on the commit, which ran the Linux legs a change runs (`check`, the four test shards, each pack's Linux leg and `ci`); a push to `main` runs no tests.
- **Dispatch**, each read with one `gh api` call from its workflow's latest run on the commit, which must have succeeded: `release-suite` (`release-suite.yml`, every leg on Linux, macOS and Windows), `quick-start` (`quick-start.yml`, which fails when its timing is over 10 minutes), `real-checks` (`real-checks.yml`, whose prompt-policy check fails when the red-team set misses its bars, and which fails rather than skips on the workflow's CI leg when `AI_GATEWAY_API_KEY` is unset), `search-bars` (`search-bench.yml`, a bench-step run, named `Search bench: bench`, whose bench fails the run on a missed bar) and `release-verify` (`release.yml`, for the 1.0.0 tarballs). Dispatch each with `gh workflow run <workflow> --ref main` once the commit is on `main` (`search-bench.yml` with its default step, `bench`).
- **Evidence**, read from [the evidence file](#the-evidence-file): `sample-set` (the [Phase 4 gate](PRD.md#phase-4-proven-on-a-sample-set): a neutral sample set made on the release candidate loads in Godot and in a Three.js load test), `measures` (the 1.0 measures read from the sample set's run records) and `confirmations` (picks confirmed in Claude Code locally and from a remote session). A missing file or record is `owed`.
- **Manual-owner:** `publish` only: the owner approves the 1.0.0 publish ([1.0.0](#100)).

### The evidence file

The owner's agent records the evidence entries in a JSON file outside the repository and points `ASSETGROVE_GATE_EVIDENCE` at it. The gate validates its shape (with zod) before reading it: a file that does not match fails every evidence entry, naming the fault. A record holds only commit shas, run ids, each sample's load results, each measure's value and each pick's confirmation method:

- `format`: `"assetgrove-gate-evidence/1"`.
- `entries`: an object of records, keyed by entry id. Every record has `commits` (one or more 40-character commit shas: the release candidate's) and may have `runs` (run ids).
- `sample-set`: `runs`, the run ids that made the set on the release candidate, and `samples`, one result per item and engine: `samples.<item>.<engine>` is `"loaded"` or `"failed"`, for each item `static-prop` (a static prop), `character` (a rigged and animated character), `sprite-strip`, `tile-set` and `sound`, in each engine `godot` (the pinned headless Godot) and `threejs` (a Three.js load test). It passes when `runs` is not empty and every item loaded in both engines, and fails naming each missing run list, missing result and failed load.
- `measures`: `runs`, the sample set's runs, whose run records it is read from, and `measures`, one `{ "bar", "value" }` per bar of the `dataBars` block in [decisions.md](decisions.md#the-data-dependent-10-bars), named by its dotted path. A `min…` bar is met at or above its value, a `max…` bar at or below it. It fails on a missed bar, an unknown bar or a bar with no measure.
- `confirmations`: `confirmations.local` and `confirmations.remote`, each `{ "run", "method" }`, the run id of a pick and the method its confirmation record names (`elicitation`, `tty`, `terminal` or `headless`; the gate's schema accepts no other). It passes when both are recorded and neither is `headless`, so the remaining methods count as gate evidence. A `delegated` pick, one an agent answered under the owner's delegation, is not: the entry proves that a person confirms, locally and remotely, and a delegated pick shows an agent answering instead.

A synthetic example, with every bar met:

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
    "measures": {
      "commits": ["2222222222222222222222222222222222222222"],
      "runs": ["run-0001", "run-0002"],
      "measures": [
        { "bar": "qa.minPrecision", "value": 0.68 },
        { "bar": "qa.minRecall", "value": 0.93 },
        { "bar": "qa.minShownJudged", "value": 120 },
        { "bar": "qa.minFilteredSampled", "value": 55 },
        { "bar": "setConsistency.maxStdDev", "value": 0.07 },
        { "bar": "setConsistency.maxBelowMedian", "value": 0.15 },
        { "bar": "setConsistency.minSetSize", "value": 6 },
        { "bar": "changeRequests.minApprovedWithinTwoVersions", "value": 0.76 },
        { "bar": "changeRequests.minRequests", "value": 34 }
      ]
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

The bar is a first committed asset in 10 minutes ([PRD.md](PRD.md#success-measures-and-the-10-exit)), and it is measured, not estimated. The workflow `quick-start.yml` runs on every run of `release.yml` (its job **quick-start**), and on its own when dispatched. On a clean Linux runner it packs core and the Godot pack with `pnpm pack`, as **pack** does, puts Godot 4.7.2 on `PATH`, and runs `node scripts/quick-start.ts --release <tarballs>`. That script lays out what [quick-start.md](quick-start.md) lists under "You need": a fresh home folder, a Godot game repository and core's tarball in `assetgrove-release/` beside it. As the operator, outside the repository, it writes the developer settings `ASSETGROVE_CONFIG` names, with `headless.operator`, the scripted provider and the approval of its provider script (`scripts/quick-start-provider.mjs`). Then it runs every line of the quick start's shell blocks in order, in the game repository, from the install through `pick`, Godot's headless import and the commit. A line ending in `# timed-run: <id>` runs its scripted equivalent, `MARKS[id]` in `scripts/quick-start.ts`, instead: the npm install (`install`), which installs core's tarball from `assetgrove-release/` so the run times a release before it is published, and the lines that need a key, Claude Code or a run id (`register`, `plan`, `apply`, `pick`). That list is the only place the run and the doc differ: a marker with no entry, or an entry no line carries, fails the run, and `test/release/quick-start.test.ts` checks both in the release suite. The quick start's key step ids are those of the Claude Code recipe (`keyRecipe("claude-code")` in `src/keys.ts`), and `test/release/keys.test.ts` checks that they match.

The job fails when a command exits non-zero or prints a Godot error line, or when the first command to the commit takes more than 10 minutes.

**Where to read the timing:** the artifact `quick-start-timing` of the release run (or of a dispatched `quick-start.yml` run) holds `quick-start-timing.json`. In it, `toCommitMs` is the wall time from the first command to the commit, measured against `bar.ms` (600000). `providerWaitMs` and `providerShare` are the time spent waiting on the provider inside that span and its share. `commands` lists each command with its own time, its provider time, its exit code and, for a marked line, the scripted command that ran. `passed` and `failure` give the verdict. The run summary prints the same line. The run uses the scripted provider, so its provider wait is near zero. A real provider's generation time is reported beside the bar, not in it (`realProvider`).

### A release's tarballs, before npm has them

To try a release's files before they are on npm, as the timed run does, install the tarballs of its [GitHub release](https://github.com/clockgrove/assetgrove/releases) rather than the registry's. In a folder beside the game repository, download them with their `.sha256` files and check each (`sha256sum -c`, or `shasum -a 256 -c` on macOS):

```sh
gh release download v<v> --repo clockgrove/assetgrove --pattern 'clockgrove-assetgrove-<v>.tgz*' --pattern 'clockgrove-assetgrove-godot-<v>.tgz*'
sha256sum -c clockgrove-assetgrove-<v>.tgz.sha256 clockgrove-assetgrove-godot-<v>.tgz.sha256
```

Then, in the game repository, `npm install -D ../<folder>/clockgrove-assetgrove-<v>.tgz ../<folder>/clockgrove-assetgrove-godot-<v>.tgz`. This records a `file:../…` dependency in `package.json` that resolves on this machine only: use it for a trial, and install from npm before committing.

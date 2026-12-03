# Release

Assetgrove is published to npm as `@clockgrove/assetgrove`, and each of its packs under its own name (the optional search as `@clockgrove/assetgrove-search`, the Godot pack as `@clockgrove/assetgrove-godot`, the icons pack as `@clockgrove/assetgrove-icons` and the tiles pack as `@clockgrove/assetgrove-tiles`). The release workflow (`release.yml`) builds, verifies and attests each tarball; the owner publishes those exact tarballs. 1.0.0 is the first npm release of core and every pack. Its decisions are under [Packaging](decisions.md#packaging).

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
- **publish** runs only when the dispatch asks to publish, once for each package on the list that is already on the registry. It needs the `npm-release` environment, whose only reviewer is the owner, and publishes the verified tarball.

- **quick-start** times [the quick start](#the-timed-quick-start) from core's and the Godot pack's tarballs, on every run.

## GitHub Releases

Every version gets a GitHub Release, tagged `v<version>`, as Pendulum's do. Before 1.0.0 that Release is how a version ships: core and the packs are at 0.x and not on npm.

`github-release.yml`, dispatched by hand on `main` with a `release.yml` run's id, makes the Release from that run. The run must have succeeded on `main` and include core's tarball, and the version is core's. The workflow attaches the run's tarballs with their `.sha256` and attestation files, checking each hash first, so the files on the Release are the ones the run verified. Its notes link the run, and GitHub's generated list of merged pull requests follows. It tags the run's commit, or uses the tag if it already points there, and marks the Release latest. From 1.0.0 on it is refused unless every attached tarball's `name@version` is on npm, so it runs after the publish. GitHub refuses the workflow's own token a tag at a commit that changes a workflow file. The run then fails and prints the `gh` commands that make the same Release by hand from the same verified files.

### A 0.x release

1. On `main`, raise `version` in every `package.json` (core's and each pack's) to the new version, and each pack's peer range on core to `^<version>`, the example pack's (`examples/assetgrove-local-style`) too when the minor version changes. Update the tarball names in [quick-start.md](quick-start.md) and [launch-guide.md](launch-guide.md) to match, since the timed quick start runs them as written.
2. Dispatch `release.yml` without publish: `gh workflow run release.yml`.
3. When it succeeds, dispatch the Release: `gh workflow run github-release.yml -f run_id=<its run id>`.

A package does not exist on the registry before its first version (core and every pack before 1.0.0, a new pack after that before its first release), so for that version the workflow stops after **verify** and the owner publishes it by hand, once.

## The release suite

A change (pull request and merge queue, `ci.yml`) runs on Linux only what has caught real problems per change:

- `pnpm check`, and the change suite (`pnpm test`) in four shards.
- For each pack, its `pnpm check` when the change touches the pack, core's `src/`, the root manifests, or a file outside the pack that its sources reach by a relative path (`touched`). A core change that breaks a pack fails the pack's check.
- Its `pnpm test` (and, for the Godot pack, the Godot setup) only when the change edits the pack's own directory, `pnpm-lock.yaml`, `pnpm-workspace.yaml` or the root `package.json` (`tested`), so dependency updates are still tested. A pack's tests have caught real problems only on changes that edited the pack; on other changes their failures were flakes. `node scripts/packs.ts list <base>` gives both decisions for each pack.

The release suite (`release-suite.yml`) runs everything else, by calling `ci.yml` with `full: true`: its test legs run both suites (`pnpm test:all`: the change suite and the release files under `test/release/`) on Linux, macOS and Windows; every pack leg runs its check and its tests on all three; the search bench (`search-bench`, the labelled library with the real SigLIP2 model, 10 to 12 minutes) runs and saves its cache; and the REUSE licence lint (`reuse`) runs. The suite fails when any of them fails. These are slow and have not caught a problem per change that the per-change checks missed, so a change does not wait for them. `test/suites.json` lists every core test file under `test/` with its suite, and gives each change file its reason (see AGENTS.md, Tests). The release suite runs as part of every release run, which publishes only after it passes, plus weekly and when dispatched: `gh workflow run release-suite.yml`.

Among the release files, the Three.js load test (`test/release/three-load.test.ts`) loads a synthetic hand-off, made by the hand-off code, with Three.js's own loaders: a meshopt and KTX2 `.glb`, an atlas index with its PNG and KTX2 pages, a sprite strip and audio, each one decoded. A dispatched run can point it at any hand-off directory in the checkout, such as the 1.0 gate's sample set: `gh workflow run release-suite.yml -f three-handoff=<dir>`, which it loads as well (`ASSETGROVE_THREE_HANDOFF`). Locally, `node scripts/three-load.ts <dir>` prints one line per item and exits 1 when any fails.

## First publish (1.0.0), by the owner

1.0.0 is the first version of core and of every pack on npm, so none of them is on the registry yet and **publish** does not run for them: the owner publishes each verified tarball by hand, once. These steps are the whole procedure.

Before step 1, raise core and every pack to `1.0.0` on `main` as in [a 0.x release](#a-0x-release), step 1, with each pack's peer range on core `^1.0.0`. Then dispatch `release.yml` without publish.

You need: an npm account that owns the `@clockgrove` scope with two-factor authentication on for writes, the GitHub CLI (`gh`) signed in to the repository, and Node 24.

1. Check the gate on the commit to release: `pnpm gate` reports every entry but `publish` as `pass` ([the 1.0 gate](#the-10-gate)). Its `release-verify` entry is the `release.yml` run, dispatched on `main` without publish, with **verify** passed on all three systems; note its run id.
2. Download each tarball's artifact into its own empty directory. The artifacts are `assetgrove-1.0.0` (core), `assetgrove-godot-1.0.0`, `assetgrove-icons-1.0.0`, `assetgrove-search-1.0.0` and `assetgrove-tiles-1.0.0` (`gh run view <run-id> --repo clockgrove/assetgrove` lists them); naming one with `-n` puts its files in the current directory rather than in a directory of that name. For core:

   ```sh
   mkdir assetgrove-1.0.0 && cd assetgrove-1.0.0
   gh run download <run-id> --repo clockgrove/assetgrove -n assetgrove-1.0.0
   ls   # clockgrove-assetgrove-1.0.0.tgz, its .sha256 and the attestation
   ```

   Steps 3 to 6 run in that directory, once for each tarball: `clockgrove-assetgrove-1.0.0.tgz`, `clockgrove-assetgrove-godot-1.0.0.tgz`, `clockgrove-assetgrove-icons-1.0.0.tgz`, `clockgrove-assetgrove-search-1.0.0.tgz` and `clockgrove-assetgrove-tiles-1.0.0.tgz`. Publish core first: each pack's peer range on core is `^1.0.0`.

3. Check the tarball is the one the run verified and attested:

   ```sh
   sha256sum -c clockgrove-assetgrove-1.0.0.tgz.sha256   # macOS: shasum -a 256 -c
   gh attestation verify clockgrove-assetgrove-1.0.0.tgz --repo clockgrove/assetgrove
   ```

4. Check what it holds with `tar -tzf <tarball>`: core's lists only `package/package.json`, `package/README.md`, `package/LICENSE` and files under `package/dist/`, `package/skills/` and `package/policy/`; a pack's lists only `package/package.json`, `package/README.md`, `package/LICENSE` and files under `package/dist/` and `package/skills/`. `package/package.json` says `"version": "1.0.0"`.
5. Sign in once and publish the tarball itself, never a fresh pack of a checkout, under the dist-tag `latest`. npm asks for the one-time password from your authenticator; pass it with `--otp` if it does not:

   ```sh
   npm login
   npm publish ./clockgrove-assetgrove-1.0.0.tgz --access public --tag latest
   ```

6. Check the registry: `npm view <name>@1.0.0 version dist-tags` shows `1.0.0` and `latest: 1.0.0`. For core, `npx @clockgrove/assetgrove@1.0.0 --help --json` prints a document with `"ok": true`.
7. Once all five are published, dispatch `github-release.yml` with the run's id ([GitHub Releases](#github-releases)): `gh workflow run github-release.yml -f run_id=<run-id>`. It tags `v1.0.0` at the commit the run built, so the next **verify** refuses to rebuild this version, and creates the Release with the five tarballs you published.

A version on npm cannot be published again. If a step after 5 shows a fault, fix it on `main`, raise the version and release again; `npm deprecate <name>@1.0.0 "<reason>"` marks the bad one.

## Later releases

Raise `version` in `package.json` on `main` (core's, and each pack's that should be released), then dispatch `release.yml` with publish. **verify** runs as above; **publish** waits for the owner's approval in the `npm-release` environment and publishes the verified tarball. Then dispatch `github-release.yml` with that run's id.

## The 1.0 gate

The gate wants core and every pack at `1.0.0`, each pack's peer range on core `^1.0.0`. While they are at 0.x its `package` entry fails, as it should: they are raised for the 1.0 release ([First publish](#first-publish-100-by-the-owner)). `pnpm gate` checks the [1.0 exit](PRD.md#success-measures-and-the-10-exit) on the checked-out commit and `pnpm gate --json` prints the same report: each entry's kind, its status (`pass`, `fail`, `missing`, `pending` or `owed`) and, for each entry that is not automated, the evidence it needs. It exits 0 when every entry but `publish` passes. The entries are in `scripts/gate-entries.json`.

- **Automated**, checked on the working tree, which must be clean: `check`, `test` (the change suite), `skill-install` (the gate installs `assetgrove` and every pack's skill with `npx skills add` from the repository into a temporary folder and checks every file arrived), `core-without-search` (the packed core, installed alone, passes `test/package.test.ts` and its `find` exits 2 `extension_unavailable`), and `package` (every `package.json` at `1.0.0`, shipping what [Packs](#packs) says). `ci-main` reads GitHub instead: the `ci.yml` merge-queue run on the commit, which ran the Linux legs a change runs (`check`, the four test shards, each pack's Linux leg and `ci`); a push to `main` runs no tests.
- **Dispatch**, each read with one `gh api` call from its workflow's latest run on the commit, which must have succeeded: `release-suite` (`release-suite.yml`, every leg on Linux, macOS and Windows), `quick-start` (`quick-start.yml`, which fails when its timing is over 10 minutes), `real-checks` (`real-checks.yml`, whose prompt-policy check fails when the red-team set misses its bars, and which fails rather than skips on the workflow's CI leg when `AI_GATEWAY_API_KEY` is unset), `search-bars` (`search-bench.yml`, a bench-step run, named `Search bench: bench`, whose bench fails the run on a missed bar) and `release-verify` (`release.yml`, for the 1.0.0 tarballs). Dispatch each with `gh workflow run <workflow> --ref main` once the commit is on `main` (`search-bench.yml` with its default step, `bench`).
- **Evidence**, read from [the evidence file](#the-evidence-file): `sample-set` (the [Phase 4 gate](PRD.md#phase-4-proven-on-a-sample-set): a neutral sample set made on the release candidate loads in Godot and in a Three.js load test), `measures` (the 1.0 measures read from the sample set's run records) and `confirmations` (picks confirmed in Claude Code locally and from a remote session). A missing file or record is `owed`.
- **Manual-owner:** `publish` only, the [first publish](#first-publish-100-by-the-owner).

### The evidence file

The owner's agent records the evidence entries in a JSON file outside the repository and points `ASSETGROVE_GATE_EVIDENCE` at it. The gate validates its shape (with zod) before reading it: a file that does not match fails every evidence entry, naming the fault. A record holds only commit shas, run ids, each sample's load results, each measure's value and each pick's confirmation method:

- `format`: `"assetgrove-gate-evidence/1"`.
- `entries`: an object of records, keyed by entry id. Every record has `commits` (one or more 40-character commit shas: the release candidate's) and may have `runs` (run ids).
- `sample-set`: `runs`, the run ids that made the set on the release candidate, and `samples`, one result per item and engine: `samples.<item>.<engine>` is `"loaded"` or `"failed"`, for each item `static-prop` (a static prop), `character` (a rigged and animated character), `sprite-strip`, `tile-set` and `sound`, in each engine `godot` (the pinned headless Godot) and `threejs` (a Three.js load test). It passes when `runs` is not empty and every item loaded in both engines, and fails naming each missing run list, missing result and failed load.
- `measures`: `runs`, the sample set's runs, whose run records it is read from, and `measures`, one `{ "bar", "value" }` per bar of the `dataBars` block in [decisions.md](decisions.md#the-data-dependent-10-bars), named by its dotted path. A `min…` bar is met at or above its value, a `max…` bar at or below it. It fails on a missed bar, an unknown bar or a bar with no measure.
- `confirmations`: `confirmations.local` and `confirmations.remote`, each `{ "run", "method" }`, the run id of a pick and the method its confirmation record names (`elicitation`, `tty`, `terminal` or `headless`). It passes when both are recorded and neither is `headless`.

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

The bar is a first committed asset in 10 minutes ([PRD.md](PRD.md#success-measures-and-the-10-exit)), and it is measured, not estimated. The workflow `quick-start.yml` runs on every run of `release.yml` (its job **quick-start**), and on its own when dispatched. On a clean Linux runner it packs core and the Godot pack with `pnpm pack`, as **pack** does, puts Godot 4.7.2 on `PATH`, and runs `node scripts/quick-start.ts --release <tarballs>`. That script lays out what [quick-start.md](quick-start.md) lists under "You need": a fresh home folder, a Godot game repository and the tarballs in `assetgrove-release/` beside it. As the operator, outside the repository, it writes the developer settings `ASSETGROVE_CONFIG` names, with `headless.operator`, the scripted provider, the Godot pack and the approval of its provider script (`scripts/quick-start-provider.mjs`). Then it runs every line of the quick start's shell blocks in order, as written, in the game repository, from the `npm install` of the tarballs through `pick`, the commit and Godot's headless import. A line ending in `# timed-run: <id>` (one that needs a key, Claude Code or a run id) runs its scripted equivalent, `MARKS[id]` in `scripts/quick-start.ts`, instead. That list is the only place the run and the doc differ: a marker with no entry, or an entry no line carries, fails the run, and `test/release/quick-start.test.ts` checks both in the release suite.

The job fails when a command exits non-zero or prints a Godot error line, or when the first command to the commit takes more than 10 minutes.

**Where to read the timing:** the artifact `quick-start-timing` of the release run (or of a dispatched `quick-start.yml` run) holds `quick-start-timing.json`. In it, `toCommitMs` is the wall time from the first command to the commit, measured against `bar.ms` (600000). `providerWaitMs` and `providerShare` are the time spent waiting on the provider inside that span and its share. `commands` lists each command with its own time, its provider time, its exit code and, for a marked line, the scripted command that ran. `passed` and `failure` give the verdict. The run summary prints the same line. The run uses the scripted provider, so its provider wait is near zero. A real provider's generation time is reported beside the bar, not in it (`realProvider`).

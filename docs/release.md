# Release

Assetgrove is published to npm as `@clockgrove/assetgrove`, and each of its packs under its own name (from 0.2.0, the optional search as `@clockgrove/assetgrove-search`, the Godot pack as `@clockgrove/assetgrove-godot`, the icons pack as `@clockgrove/assetgrove-icons` and the tiles pack as `@clockgrove/assetgrove-tiles`). The release workflow (`release.yml`) builds, verifies and attests each tarball; the owner publishes those exact tarballs. Its decisions are under [Packaging](decisions.md#packaging).

## Packs

A pack is a directory under `packages/` whose `package.json` has an `assetgrove` field. `scripts/packs.ts` lists them, and CI, release and the gate read that list; none of them names a pack, so a new pack gets its CI legs, its release and its gate entries with no edit to any of them.

- **CI** (`ci.yml`): the `packs` job lists the packs, and the `pack` job runs one leg per pack and system, named `pack (<directory>, <system>)`: Linux on a pull request; Linux, macOS and Windows in the merge queue and on `main`. A leg installs core's and the pack's locked dependencies and runs the pack's `pnpm check` and `pnpm test`, only when the change touches the pack, core's `src/`, the root manifests, or a file outside the pack that its sources reach by a relative path (`node scripts/packs.ts list <base>` says which). The required `ci` check needs every leg.
- **Release**: below. A pack ships `dist/` (and `skills/` when it has a skill) and has its own `test/package.test.ts`, which tests the released tarball when verify has put it in the pack's `out/`, and otherwise packs fresh.
- **Gate**: the `package` entry checks every pack's `package.json`, the `skill-install` entry installs each pack's skill (named by its `skills/<dir>/SKILL.md`), and `ci-main` requires every pack's leg on each system its `packSystems` lists.

## What the release workflow does

The workflow is dispatched by hand on `main`; nothing triggers it otherwise.

- **plan** lists what to release with `node scripts/packs.ts release`: every pack whose `name@version` is not yet on the registry (its version changed since it was last published), and core unless its `name@version` is already there while a pack is listed. A pack already published at its version is left out, and a pack released on its own goes through **verify** and **publish** without core. With no pack to release, core stays on the list, and its refusal of a published version stops the run.
- **pack**, once per package on that list, with the same steps for core and each pack: it packs the package once with `pnpm pack` in its directory, records the tarball's sha256, runs `npm publish --dry-run` and refuses a version that already exists (and, for core, a Git tag `v<version>`). It attests the tarball and uploads the tarball, its `.sha256` and its attestation as the artifact `<directory>-<version>` (`assetgrove-<version>` for core).
- **verify** installs and runs each tarball on Linux, macOS and Windows with `ASSETGROVE_TEST_TARBALL=<tgz> node --test test/package.test.ts` in the package's directory, the tarball downloaded into its `out/`: core's test reads the variable, a pack's reads `out/`.
- **publish** runs only when the dispatch asks to publish, once for each package on the list that is already on the registry. It needs the `npm-release` environment, whose only reviewer is the owner, and publishes the verified tarball.

- **quick-start** times [the quick start](#the-timed-quick-start) from core's and the Godot pack's tarballs, on every run.

A package does not exist on the registry before its first version (core before 0.1.0, a new pack before its first release), so for that version the workflow stops after **verify** and the owner publishes it by hand, once.

## The release suite

A change is checked on Linux only (`ci.yml`). The release suite (`release-suite.yml`) runs `ci.yml`'s test and pack legs on Linux, macOS and Windows. It runs as part of every release run, which publishes only after it passes, plus weekly and when dispatched: `gh workflow run release-suite.yml`.

## First publish (0.1.0), by the owner

You need: an npm account that owns the `@clockgrove` scope with two-factor authentication on for writes, the GitHub CLI (`gh`) signed in to the repository, and Node 24.

1. Dispatch `release.yml` on `main` without publish and wait for **verify** to pass on all three systems.
2. Download the run's artifact into an empty directory. `<artifact>` is the artifact's name as the run lists it (`gh run view <run-id> --repo clockgrove/assetgrove` shows it); naming it with `-n` puts its files in the current directory rather than in a directory of that name:

   ```sh
   mkdir assetgrove-0.1.0 && cd assetgrove-0.1.0
   gh run download <run-id> --repo clockgrove/assetgrove -n <artifact>
   ls   # clockgrove-assetgrove-0.1.0.tgz, its .sha256 and the attestation
   ```

   Steps 3 to 5 run in this directory.

3. Check the tarball is the one the run verified and attested:

   ```sh
   sha256sum -c clockgrove-assetgrove-0.1.0.tgz.sha256   # macOS: shasum -a 256 -c
   gh attestation verify clockgrove-assetgrove-0.1.0.tgz --repo clockgrove/assetgrove
   ```

4. Check what it holds: `tar -tzf clockgrove-assetgrove-0.1.0.tgz` lists only `package/package.json`, `package/README.md`, `package/LICENSE` and files under `package/dist/`, `package/skills/` and `package/policy/`, and `package/package.json` says `"version": "0.1.0"`.
5. Sign in and publish the tarball itself, never a fresh pack of a checkout, under the dist-tag `latest`. npm asks for the one-time password from your authenticator; pass it with `--otp` if it does not:

   ```sh
   npm login
   npm publish ./clockgrove-assetgrove-0.1.0.tgz --access public --tag latest
   ```

6. Check the registry: `npm view @clockgrove/assetgrove@0.1.0 version dist-tags` shows `0.1.0` and `latest: 0.1.0`, and `npx @clockgrove/assetgrove@0.1.0 --help --json` prints a document with `"ok": true`.
7. Tag the commit the run built (`git tag v0.1.0 <commit> && git push origin v0.1.0`), so the next **verify** refuses to rebuild this version.

A version on npm cannot be published again. If a step after 5 shows a fault, fix it on `main`, raise the version and release again; `npm deprecate @clockgrove/assetgrove@0.1.0 "<reason>"` marks the bad one.

## Later releases

Raise `version` in `package.json` on `main` (core's, and each pack's that should be released), then dispatch `release.yml` with publish. **verify** runs as above; **publish** waits for the owner's approval in the `npm-release` environment and publishes the verified tarball.

## The 0.2.0 release candidate (Phase 2)

Core and every pack are at `0.2.0`. `pnpm gate --json` lists the Phase 2 gate: each entry's kind (`automated`, `dispatch` or `manual-owner`) and, for each entry that is not automated, the evidence it needs.

- **Core** packs as above. Installed alone it passes `test/package.test.ts`, and its `find` exits 2 `extension_unavailable`: core works without search.
- **Search** is a pack: it packs with `pnpm pack` in its directory. Its `prepack` compiles `src/` to `dist/` (Node does not strip types under `node_modules`), and the tarball holds only `package.json`, `README.md`, `LICENSE`, `dist/` and `skills/`; `assetgrove.entry` is `./dist/extension.js`. Its `test/package.test.ts` checks the listing and imports the packed entry with type stripping off, from a fresh pack or from the released tarball in `out/`.
- **Godot** is a pack packed the same way: `prepack` compiles `src/` to `dist/` and copies its build script `src/build.gd` there, so the tarball holds only `package.json`, `README.md`, `LICENSE`, `dist/` and `skills/`. Its `test/package.test.ts` checks that listing, `dist/build.gd` in it, and imports the packed entry with type stripping off, finding the build script beside it, from a fresh pack or from the released tarball in `out/`.
- **Icons** is a pack packed the same way as search: `prepack` compiles `src/` to `dist/`, and the tarball holds only `package.json`, `README.md`, `LICENSE`, `dist/` and `skills/`. Its `test/package.test.ts` checks that listing and imports the packed entry with type stripping off, from a fresh pack or from the released tarball in `out/`.
- **Tiles** is a pack packed the same way as search: `prepack` compiles `src/` to `dist/`, and the tarball holds only `package.json`, `README.md`, `LICENSE`, `dist/` and `skills/`. Its `test/package.test.ts` checks that listing and imports the packed entry with type stripping off, from a fresh pack or from the released tarball in `out/`.
- **Skills:** the gate installs `assetgrove` and every pack's skill with `npx skills add` from the repository into a temporary folder and checks every file arrived.
- **Search bars:** the gate reads the latest successful `search-bench.yml` run on `main` that uploaded `search-bench-report`. It fails unless the commit that last changed the bars table in [decisions.md](decisions.md#search-bars-design-section-79) is older than that run, and fails on any bar the report counts as missed; speed bars measured off the reference box are the `search-speed-bars` entry, checked by hand.
- **Publish:** steps 2 to 7 above, once for each tarball (`clockgrove-assetgrove-0.2.0.tgz`, `clockgrove-assetgrove-search-0.2.0.tgz`, `clockgrove-assetgrove-godot-0.2.0.tgz`, `clockgrove-assetgrove-icons-0.2.0.tgz` and `clockgrove-assetgrove-tiles-0.2.0.tgz`), the search tarball's listing as the bullet above says, then one tag `v0.2.0`.

## The timed quick start

The bar is a first committed asset in 10 minutes ([PRD.md](PRD.md#success-measures-and-the-10-exit)), and it is measured, not estimated. The workflow `quick-start.yml` runs on every run of `release.yml` (its job **quick-start**), and on its own when dispatched. On a clean Linux runner it packs core and the Godot pack with `pnpm pack`, as **pack** does, puts Godot 4.7.2 on `PATH`, and runs `node scripts/quick-start.ts --release <tarballs>`. That script lays out what [quick-start.md](quick-start.md) lists under "You need": a fresh home folder, a Godot game repository and the tarballs in `assetgrove-release/` beside it. As the operator, outside the repository, it writes the developer settings `ASSETGROVE_CONFIG` names, with `headless.operator`, the scripted provider, the Godot pack and the approval of its provider script (`scripts/quick-start-provider.mjs`). Then it runs every line of the quick start's shell blocks in order, as written, in the game repository, from the `npm install` of the tarballs through `pick`, the commit and Godot's headless import. A line ending in `# timed-run: <id>` (one that needs a key, Claude Code or a run id) runs its scripted equivalent, `MARKS[id]` in `scripts/quick-start.ts`, instead. That list is the only place the run and the doc differ: a marker with no entry, or an entry no line carries, fails the run, and `test/quick-start.test.ts` checks both on every pull request.

The job fails when a command exits non-zero or prints a Godot error line, or when the first command to the commit takes more than 10 minutes.

**Where to read the timing:** the artifact `quick-start-timing` of the release run (or of a dispatched `quick-start.yml` run) holds `quick-start-timing.json`. In it, `toCommitMs` is the wall time from the first command to the commit, measured against `bar.ms` (600000). `providerWaitMs` and `providerShare` are the time spent waiting on the provider inside that span and its share. `commands` lists each command with its own time, its provider time, its exit code and, for a marked line, the scripted command that ran. `passed` and `failure` give the verdict. The run summary prints the same line. The run uses the scripted provider, so its provider wait is near zero. A real provider's generation time is reported beside the bar, not in it (`realProvider`).

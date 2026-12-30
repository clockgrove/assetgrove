# Tooling and packaging

## Language and tooling

Assetgrove is TypeScript, developed and tested on Node 26.15.0, managed with pnpm (pinned through `packageManager`, enabled with corepack). Node runs the `.ts` sources directly with type stripping, so development has no build step. The published packages run on Node 26 or later. The code therefore uses erasable syntax only (no enums, namespaces or parameter properties), and imports name their `.ts` files.

- CI installs with `pnpm install --frozen-lockfile --ignore-scripts`, so no dependency may need an install script.
- `pnpm check` runs `biome check .`, then `tsc --noEmit`, then the LFS budget check (`scripts/lfs-budget.ts`); `pnpm format` runs `biome format --write .`. Each pack runs the Biome and `tsc` steps in its own folder.
- `pnpm test:budget` gives its working-tree diff temporary Git LFS storage. This keeps clean filters active when validation mounts `.git` read-only.
- TypeScript 7.0 in core and every pack, moved together; `@types/node` 26 in core and every pack, all four declaring `engines.node` `>=26`, so `tsc` refuses an API Node 26 lacks; Dependabot ignores `@types/node` majors. Tests read syntax trees with `@babel/parser`: TypeScript 7 drops the classic compiler API, and `typescript/unstable/*` runs `tsc` in another process.

## Offline test shards

Each runner expands the suite globs and assigns the longest files first to the lightest shard. All machines use the same committed Node file durations in milliseconds (`scripts/test-timings.json`), portable path order and shard number to agree on membership. Unknown files get the upper median of known suite times, or equal weight if none are usable. This keeps discovery independent of the snapshot.

Keep look-dev CLI release tests for spend, loss of work, licensing, provenance and credit. Use full runs only for distinct end-to-end flows. Replaying every past fix serially makes one file determine release time.

To refresh during a planned run, use `pnpm test:all --test-reporter=spec --test-reporter-destination=stdout --test-reporter=./scripts/test-timings.ts --test-reporter-destination=timings.json`. Review the successful file summaries and replace the snapshot together. Adding a test needs no timing edit.

## Biome formats and lints: a dev-only native binary

`pnpm check` formats and lints with Biome (`@biomejs/biome`, pinned exactly), and type-checks with `tsc --noEmit`. Biome checks the tree in under a second.

- **The exception to the no-native-binary rule.** Biome is a prebuilt native binary. It is allowed because it is a dev dependency of core and of each pack, so it never reaches a published package. It arrives through optional platform packages, so it needs no install script.
- **`biome.json`** sets the format (line width 100, two-space indent, double quotes, semicolons, trailing commas in code and none in JSON). It lists each lint rule by hand (`preset: none`). Markdown is format-checked except `docs/library.md`, `docs/settings.md` and `skills/**/*.md`, whose YAML or JSON examples Biome would rewrite.
- **Core never imports GroveIndex or its native dependencies.** The GritQL plugin `biome/core-boundary.grit` runs over `src/` and `test/`. A static import, a re-export, a dynamic `import()` or an `import("…")` type naming GroveIndex, LanceDB, Transformers.js or onnxruntime fails the check. `test/release/core-boundary-lint.test.ts` lints each case through Biome.

## Skill evaluations

[Claude Code plugin evals](https://code.claude.com/docs/en/plugin-evals) use the shipped skills in place. Positive loading cases require the target and reject unrelated skills. Icons, Godot and tiles also allow the core skill because each pack asks Claude to load it. A request for a first asset in a described style also allows the art direction skill. Task cases score the final answer in both runs and report skill use separately so the baseline can earn full marks. Only the offline contract test runs in automation because a live comparison uses a Claude account.

## Packaging

There are five packages, each packed to its own tarball. They are `@clockgrove/assetgrove` (core), the standalone `-make` library and three packs, `-godot`, `-icons` and `-tiles`. All ship compiled JavaScript, because Node refuses to strip types inside `node_modules`.

- `tsc -p tsconfig.build.json` builds `dist/`, and `rewriteRelativeImportExtensions` turns `.ts` imports into `.js`.
- Core ships `package.json`, the README, the LICENSE, `dist/`, `skills/`, `policy/` (the prompt-policy data) and `rig/` (the shared rig templates and gaits). `test/package.test.ts` checks the `npm pack --dry-run --json` listing.
- `test/package.test.ts` installs the tarball (this checkout packed, or the one `ASSETGROVE_TEST_TARBALL` names) and runs `assetgrove --help --json`, `--version`, the extension API, a dry-run `stage` and a `rig` on a shipped template.
- Core and every pack carry the same version and move together. The release workflow is in [release.md](../release.md).

## No native builds in core's install

pnpm 11 and later exit 1 on a build script no one approved, and a consumer's pnpm never reads core's own `allowBuilds`. So no package in core's production dependency tree may have a `preinstall`, `install` or `postinstall` script, or a `binding.gyp`. A dependency that needs a native build, even an optional one, is a dependency core does not take. `test/package.test.ts` installs the packed tarball with pnpm into a fresh project with an empty lockfile. It expects exit 0, no ignored-build notice and no build script in the installed tree. Packs' own native builds are theirs to declare (`allowBuilds` in the pack's `assetgrove` manifest field).

## Real checks share one 35 USD budget

Real-provider checks run through Assetgrove's own spend controls, under 35 USD in total (`test/real/budget.ts`): 25 USD for CI, whose ledger persists across runs, and 10 USD for local runs. A full run costs about 4 USD.

- The leg is `ci` when `CI` is set, else `local`. Its ledger persists: `ASSETGROVE_REAL_LEDGER` when set, else `<state home>/assetgrove/real-checks/<leg>`. The remainder under the work-item cap is the budget left.
- `caps.workItemUsd` and `caps.dailyUsd` are the leg's share, and `caps.runUsd` is 10 USD. Each file's forecast fits its allocation at the route prices. Image-output cases use the planner’s prompt allowance and their actual reference counts so unused reference slots leave room for the paired likeness check. Optional animation QA gets 0.32 USD. Each stability batch fits as many whole cases as 0.64 USD allows at the configured repeat count. One `pnpm test:real` runs every check in one process (`--test-isolation=none`), so the run cap bounds them together.
- Each check calls through the product (`Caller`, `Budget`, the ledger) under the work item `real-checks`. A forecast above what is left is refused before a provider is reached.
- With no keys, every check skips and `pnpm test:real` exits 0.

## Model availability at release

Collect model IDs from the adapters, price table, specialist speech and decision catalogs and configured routes and roles. Check exact IDs so a dated alias cannot retire a different model by substring. The release plan blocks on unreadable sources, shutdowns through day 180 UTC and missing covered gateway listings. Pull requests exercise the recorded tables offline. Use the existing lockfile's MIT-licensed mdast and micromark GFM table parsers and hast HTML parser for the two page formats, and Zod for the public JSON lists.

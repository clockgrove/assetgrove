# Assetgrove agent rules

These rules apply to every contributor, human or agent.

## Node

Development uses Node 26.15.0, the version CI runs. Published packages support Node 26 or later.

## Public repository

- Never commit secrets, credentials, tokens, personal data or anything private. Tests and examples use synthetic values. Provider keys come from the environment, never from files.
- Never commit a game's private art, style references or prompts unless its owner has published them.
- If a task seems to need something private, stop and ask in the issue.

## Issues

- Maintainers and their agents file every issue with Pendulum's `pendulum-file` skill (`pendulum file-issue`): it sets the native issue type (`Feature`, `Task` or `Bug`) and exactly one of `P0`, `P1`, `P2`, refuses an issue without both and verifies both once filed. Add `--labels pendulum:objective,pendulum:draft`, so Pendulum tracks it; only a very small fix goes without. Whoever files one starts it in the same turn with `pendulum start`, or says in its first line what it waits for. Anyone else uses the issue forms in [CONTRIBUTING.md](CONTRIBUTING.md).

## Scope

- Assetgrove is generic. A game's style bible, manifest format or validator lives in the game's repository and reaches Assetgrove as data (a target profile), never as code here.
- Model providers sit behind adapters (`src/providers/adapter.ts`) that declare how their calls are billed; core decides what is paid. Provider SDK types never leak past them.
- Every generated file carries provenance: model, route, prompt, parameters, seed where supported, request ID, time and cost.
- Spend is bounded. Every run reserves against a cost cap before calling a provider, and refuses when it would exceed it. Every paid call also reserves against the ledger `<stateDir>/spend.jsonl`, capped by the developer settings (`src/spend.ts`, [docs/settings.md](docs/settings.md#caps-and-ledger)).
- Approval is human. Assetgrove filters and presents candidates; it never marks an asset approved.
- Media is format-agnostic: each output declares its media type, and `.gitattributes` decides Git LFS storage. Code never lists allowed formats.
- A change adds no entry to a file that unrelated changes also add to when the item can carry it itself. A list that must exist is sorted and checked against what it lists.

## Replacing something

When a file format, flag, command or code path is replaced, remove the old one in the change that moves its last user over. Ship no deprecation notice with the removal left for later. A known user in another repository moves first, in its own pull request.

## Docs

Docs are held to a word limit per `##` or `###` section (`test/doc-budgets.test.ts`). A new section gets the default limit; a doc's total is not capped. A PR edits only the sections its issue concerns, and never trims, rewords or drops a line in another section to fit a limit. A section that would go over its limit is split into `###` sections, or its limit is raised with the owner's decision.

## Design reference

Add or update a rule on its subject page in [docs/decisions/](docs/decisions/) in the same pull request as the code, creating a page for a new subject. Keep only the current rule and its reason, replacing or removing superseded rules.

## Dependencies

- Use an existing SDK or library before writing your own. For a protocol, file format, codec or provider API, look first for the official SDK, then for a maintained library with a compatible licence.
- Write it yourself only when nothing fits. That means no library exists or its licence doesn't fit, or it needs an install script or a native binary. It also covers output that must be byte-for-byte deterministic when no library guarantees that. Record the exception in the design reference, [docs/decisions/](docs/decisions/): what you looked at, and why it didn't fit.
- Say in the pull request which library you chose, or which recorded exception applies. Reviewers treat new hand-written protocol, format or codec code without a recorded exception as a finding.

## Tests

Run tests with `pnpm test <files>`, `pnpm test` (the change suite), `pnpm test:release` (the release files) or `pnpm test:all` (both), never bare `node --test`. `scripts/test.ts` turns on Node's compile cache and runs at most min(4, cores − 1) files at a time; `ASSETGROVE_TEST_CONCURRENCY` overrides it.

A change runs only the fast Linux checks; everything else runs in the release suite ([docs/release.md](docs/release.md#the-release-suite)). Adding a job, matrix leg, operating system or suite rerun to what every change runs is an owner decision: propose it in the issue.

The change suite is `test/*.test.ts`, capped at 450 top-level tests (`CHANGE_CAP` in `scripts/suites.ts`). It holds contract checks, one focused test per must-have rule, and one end-to-end flow per command family. Every other core test lives in `test/release/`. A new test goes there unless it has one of the change-suite reasons.

The first line of a change file names its reason from `scripts/suites.ts`: `// suite: <reason>`. A release file has no such line, and no list names the test files. `test/suites.test.ts` fails on a missing or unknown reason, an uncovered must-have or family, or a change suite over its cap.

`test/fixtures/env.ts` points `ASSETGROVE_CONFIG` at a settings file and `stateDir` in a temp directory outside any repository. The base settings are headless and give `scripted` a `prepaid` $100 limit. The fixture unsets every variable `checkEnvironment` refuses. `resetSettings` runs before every top-level test, so a change by `writeSettings`, `useAttended`, `useHeadless`, `approveCommand` or `declareLimit` lasts for one test.

Write tests by these rules:

- One test per behaviour, and one regression test per fix that fails without it.
- Call functions, not processes. A change test runs the CLI with `cli` (`src/testing/cli.ts`) and the MCP server with `connectMcp` (`src/testing/mcp.ts`). `pnpm check` fails on `node:child_process` in a change test (`biome/no-child-process.grit`) unless `test/spawn-allowlist.json` names the file with what only a separate process shows. Git and other fixture tools run through `test/fixtures/` helpers.
- Test boundary cases: the value at a limit and either side of it, not every value between.
- Assert codes, fields and behaviour, never prose wording or source text matched by a regex.
- No real sleeps. Mock the clock (`mock.timers`) or wait on an event. `pnpm check` fails on `setTimeout` or a `node:timers` delay in a change test (`biome/no-real-sleep.grit`) unless `test/sleep-allowlist.json` names the file with its reason.
- Tests use the scripted provider and never call a real model. Real-provider checks (`pnpm test:real`) are opt-in and skip without a key.

`biome.json` exempts exactly the allowlisted files from each rule; `test/suites.test.ts` fails when they disagree, an entry has no reason, or a listed file no longer spawns or sleeps. `test/release/` is outside both rules.

`pnpm test:budget` fails when a change's net test lines (`test/`, `packages/*/test`) exceed half its net production lines (`src/`, `packages/*/src`) plus 150. It counts the working tree, untracked files included, against the merge-base with `origin/main`, or with `--base <ref>` when given. It runs no tests. An exception is an entry in `test-budget.json` naming the owner decision that allows it; never add one without that decision.

Sentinel mutants keep the must-have behaviours tested. Each `test/sentinels/<name>.patch` breaks one behaviour in `src/`, and its `Must fail:` lines name the test files that must catch it. `pnpm test:sentinels` checks those files pass on the clean tree and fail with each patch applied; a patch that no longer applies fails. `test/pinned.json` names tests no sentinel exercises that must stay. When you move a guarded line, update its patch in the same change. Never delete a sentinel or a pinned test to make the command pass.

### Linux, macOS and Windows

The release suite runs on all three systems, so write code and tests that hold on each:

- Compare files and folders by real path, never as typed. macOS keeps its temp folder behind a symlink (`/var` is `/private/var`), and Windows can return an 8.3 short name.
- A test that compares paths or asks Git about a temp folder takes its real path first (`realpathSync(await mkdtemp(...))`).
- Don't assume `/` in a path the system returns, a POSIX signal name, or a folder named for another system.
- Read every text file with either line ending; Windows checkouts and Godot on Windows write CRLF. Each parser of a text format Assetgrove reads back has a CRLF test: `project.godot`, `.tres`, `.import`, cards, folder logs and indexes, bibles. A new parser gets one too.

`scripts/test.ts` runs the suite with `TMPDIR` pointing at a symlink to the real temp folder, so a typed-path comparison fails on Linux too. `ASSETGROVE_TEST_REAL_TMP=1` turns that off. Windows short names, signals and terminal behaviour are caught only by the release suite.

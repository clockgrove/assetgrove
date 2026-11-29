# Assetgrove agent rules

Assetgrove is a public repository. These rules apply to every contributor, human or agent.

## Public repository

- Never commit secrets, credentials, tokens, personal data or anything private. Use synthetic values in tests and examples. Model provider keys come from the environment, never from files.
- Never commit a game's private art, style references or prompts unless that game's owner has published them. Test fixtures are synthetic.
- If a task seems to need something private, stop and ask in the issue.

## Scope

- Assetgrove is generic. Anything specific to one game — its style bible, its manifest format, its validator — lives in that game's repository and reaches Assetgrove as data (a target profile), never as code here.
- Model providers sit behind adapters (`src/providers/adapter.ts`) that declare how their calls are billed; core decides what is paid. Provider SDK types never leak past them.
- Every generated file carries provenance: model, route, prompt, parameters, seed where supported, request ID, time and cost.
- Spend is bounded: every run reserves against a cost cap before calling a provider, and refuses when it would exceed it. Every paid call also reserves against the cross-run ledger `<stateDir>/spend.jsonl`, whose caps come from the developer settings (`src/spend.ts`, docs/settings.md).
- Approval is human. Assetgrove filters and presents candidates; it never marks an asset approved.
- Media is format-agnostic: each output declares its own media type, and `.gitattributes` decides Git LFS storage. Code never lists allowed formats.

## Replacing something

- When a file format, flag, command or code path is replaced, remove the old one in the change that moves its last user over, not in a later release. Don't ship a deprecation notice with the removal left for later. A known user outside this repository (another Clockgrove repository) moves first, in its own pull request, then the removal lands.
- Reason: a deprecated path left for later is code nobody exercises and a decision nobody comes back to, so it stays.

## Dependencies

- Use an existing SDK or library before writing your own. For a protocol, a file format, a codec or a provider's API, look first for the official SDK, then for a maintained library whose licence this repository can take. Reason: hand-written protocol code falls behind its standard, and every line of it is ours to maintain.
- Write it yourself only when nothing fits: no library exists, the licence doesn't fit, it needs an install script or a native binary this repository avoids, or the output must be byte-for-byte deterministic and no library guarantees that. Record the exception in [docs/decisions.md](docs/decisions.md): what you looked at, and why it didn't fit.
- Say in the pull request which SDK or library you chose, or which recorded exception applies. A reviewer treats new hand-written protocol, format or codec code with no recorded exception as a finding.

## Tests

Keep the per-change checks light. A change (pull request and merge queue) runs, on Linux, only what has caught real problems per change: `pnpm check`, the change suite, and each pack's `pnpm check` when the change touches the pack or what it reads of core; a pack's `pnpm test` runs only when the change edits the pack's own directory, `pnpm-lock.yaml`, `pnpm-workspace.yaml` or the root `package.json` (`node scripts/packs.ts list <base>` says which, as `touched` and `tested`). Everything heavier runs in the release suite (`release-suite.yml`: weekly, for every release and on dispatch): macOS and Windows (below), the release files, every pack's tests, the search bench and the REUSE lint. Reason: per change, the search bench and the REUSE lint never failed, and a pack's tests failed only as flakes on changes that did not edit the pack; a core change that breaks a pack fails the pack's check.

The change suite is `test/*.test.ts`, capped at 450 top-level tests. It holds contract checks, one focused test per must-have rule and one end-to-end flow per command family. Every other core test file lives in `test/release/`. `test/suites.json` lists every test file once, with its suite, and each change file's one reason. The fixed set of reasons is in `scripts/suites.ts`, and `test/suites.test.ts` fails on an unlisted file, a file listed twice, a change file without an allowed reason, a must-have item or family left uncovered, or a change suite over its cap. A new test goes in the release suite unless it is one of those reasons. A change file's MCP test connects the official client to the server in process with `connectMcp` (`src/testing/mcp.ts`), and its CLI test runs the CLI with `cli` (`src/testing/cli.ts`). `pnpm test` runs the change suite, `pnpm test:release` the release files and `pnpm test:all` both. Helpers and fixtures (`test/fixtures/`, `test/real/`) are shared. Adding a CI job, a matrix leg, an operating system, or a step that reruns the suite (coverage runs, mutation runs, repeated passes) to what every change runs is an owner decision: propose it in the issue, never as part of a change. Reason: per-change overhead is paid by every Objective, and it has repeatedly grown back.

Write tests by these rules:

- One test per behaviour. Don't split one behaviour across tests, and don't fold several behaviours into one.
- One regression test per fix: it fails without the fix and passes with it.
- Call functions, not processes. A change test runs the CLI with `cli` from `src/testing` and the MCP server with `connectMcp`, never as a child process. `pnpm check` fails on `node:child_process` in a change test file (`biome/no-child-process.grit`) unless `test/spawn-allowlist.json` names the file with its reason: what only a separate process shows, such as a second process holding a lock, an exit code, or the packed bin. Git and other fixture tools run through `test/fixtures/` helpers.
- Test boundary cases, not variant tables: the value at a limit and either side of it, not every value in between.
- No assertions on prose wording or on source text matched by a regex. Assert codes, fields and behaviour.
- No real sleeps. Mock the clock (`mock.timers` in `node:test`) or wait on an event. `pnpm check` fails on `setTimeout` or a `node:timers` delay in a change test file (`biome/no-real-sleep.grit`) unless `test/sleep-allowlist.json` names the file with its reason.
- Keep within the budget below.

Each allowlisted file is also exempted in `biome.json`'s override for its rule. `test/suites.test.ts` fails when the two disagree, when an entry has no reason, or when a listed file no longer spawns or sleeps. Files in `test/release/` are outside both rules.

The test suite has a budget per change: `pnpm test:budget` fails when net test lines (`test/`, `packages/*/test`) exceed half the net production lines (`src/`, `packages/*/src`) plus 150, measured against `PENDULUM_BASE_SHA`, else the merge-base with `origin/main`. It measures that base against the working tree, so uncommitted changes and untracked files that are not ignored count, and runs no tests. An exception is an entry in `test-budget.json` that names the owner decision allowing it; never add one without that decision.

Sentinel mutants keep the must-have behaviours tested. Each `test/sentinels/<name>.patch` breaks one behaviour in `src/`, and its `Must fail:` lines name the test files that must catch it. `pnpm test:sentinels` checks that those files pass on the clean tree. It then applies each patch in a temporary copy of the tree and checks that every named file fails. A patch that no longer applies fails the command. `test/pinned.json` names the tests no sentinel exercises that must stay (docs, skills, policy data, the packed bin), and the command fails when one is absent or skipped. When you move or rewrite a guarded line, update its patch in the same change. Never delete a sentinel or a pinned test to get the command passing.

Tests use a scripted generation provider and never call a real model by default. Real-provider checks are opt-in and skip cleanly without a key.

Run tests with `pnpm test <files>` (or `pnpm test` for the change suite, `pnpm test:all` for both), never bare `node --test`: `pnpm test` turns on Node's compile cache and runs at most min(4, cores - 1) test files at a time (`ASSETGROVE_TEST_CONCURRENCY` overrides it), so the suite starts fast and doesn't flood a shared machine.

A change (pull request and merge queue) runs the suite on Linux only. The release suite (`release-suite.yml`) runs it on Linux, macOS and Windows for each release, weekly and when dispatched. Write code and tests that hold on all three:

- Compare files and folders by real path, never by the path as typed. macOS keeps its temp folder behind a symlink (`/var` is `/private/var`) and Windows can hand back an 8.3 short name, so a typed path and Git's top level differ for the same folder.
- A test that makes a temp folder takes its real path first (`realpathSync(await mkdtemp(...))`) when it will compare paths or ask Git about the folder.
- Don't assume `/` in a path the system returns, a POSIX signal name on a killed process, or that a folder named for one system exists on another.
- Read every text file with either line ending. A Windows checkout and Godot on Windows write CRLF.

Reason: a failure only macOS or Windows shows is not seen until the release suite runs, possibly days later.

Two of these conventions are reproduced on Linux:

- A symlinked temp folder: `scripts/test.ts`, which `pnpm test` and `pnpm test:touched` run, runs the suite with `TMPDIR` pointing at a symlink to the real temp folder, as macOS's `/var` → `/private/var` does. A comparison of a typed path with a real one then fails on Linux too. Set `ASSETGROVE_TEST_REAL_TMP=1` to run on the real temp folder. CI's change suite gets the link only when its Test step runs `node scripts/test.ts --test-shard=…`; until then the Godot doctor's regression test makes its own link.
- CRLF line endings: each parser of a text format Assetgrove reads back has a test that gives it CRLF input. These are `project.godot`, `.tres` and `.import`, cards, folder logs and indexes, and bibles. A new parser of a file a person or an engine may write gets one too.

Others stay macOS- or Windows-only and are caught only by the release suite: Windows 8.3 short names, signals (Windows has no POSIX signals), and terminal behaviour (the console, TTY detection and colour).

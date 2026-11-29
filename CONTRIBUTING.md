# Contributing to Assetgrove

Until 1.0, Assetgrove does not accept pull requests from outside contributors: the design is still changing quickly. Issues are welcome, and so are private security reports ([SECURITY.md](SECURITY.md)).

Assetgrove is licensed under the [MIT License](LICENSE). Contributions are accepted under the MIT License: by opening a pull request you agree that your contribution is licensed under it, and you confirm that you have the right to license it so.

Read [AGENTS.md](AGENTS.md) for the repository rules; they apply to human and agent contributors alike.

## Issues

Search the existing issues first. Each issue has a native type (`Feature`, `Task` or `Bug`) and exactly one priority label: `P0`, `P1` or `P2`.

## Pull requests

- Reference the issue the pull request resolves, for example `Fixes #123`, and keep it to that one outcome.
- Report the commands you ran and their results.
- Never include credentials, secrets, personal data or private source in an issue, a pull request or a commit.

## Tests

The suite has a size budget and a coverage guard (issue #567):

- `pnpm test:budget` fails when a change's net test lines (text files under `test/` and `packages/*/test`) exceed 0.5 × max(0, net production lines under `src/` and `packages/*/src`) + 150. It measures against `PENDULUM_BASE_SHA`, or else the merge-base with `origin/main`. The only exceptions are owner decisions recorded in `test-budget.json`. Each entry gives the extra lines, the reason and the URL of the owner's decision. It lifts the budget only of the change that adds it.
- `pnpm test:coverage --out <dir>` runs each test file alone, with Node's built-in coverage. It writes one lcov per test file and a merged lcov. A pack's test files need that pack's own `pnpm install`.
- `pnpm test:coverage-guard --base <sha>` is for changes that leave production code alone. It fails when such a change uncovers a line, branch or function the base's tests covered. It also fails when more tests are skipped, and refuses a change that touches `src/` or `packages/*/src`. It measures the base twice and counts an entry as covered there only when both runs cover it. It reports an entry as lost only after the base test files that covered it miss it on head up to four more times, because a few paths (lock contention, timers) run only on some runs. It caches the base's coverage by commit and system under `node_modules/.cache/coverage-guard`. CI runs it when a change deletes test lines.
- Every test file belongs to exactly one area in `test/areas.json`: `money-trust`, `library`, `images-3d`, `audio`, `surfaces` or `packs`. Add each new test file there.

## Security

Report a suspected vulnerability privately, as [SECURITY.md](SECURITY.md) describes, never in a public issue or pull request.

# Contributing to Assetgrove

Pull requests are welcome. For anything beyond a small fix, open an issue first, so the outcome is agreed before you write the code. For everything else:

- **A bug:** [open a bug report](https://github.com/clockgrove/assetgrove/issues/new?template=bug.yml).
- **A feature request:** [open a feature request](https://github.com/clockgrove/assetgrove/issues/new?template=feature.yml).
- **A question, feedback or an idea:** [GitHub Discussions](https://github.com/clockgrove/assetgrove/discussions).
- **A suspected vulnerability:** report it privately, as [SECURITY.md](SECURITY.md) describes.

Never paste a key, a token or private art in any of them.

Assetgrove is licensed under the [MIT License](LICENSE). By opening a pull request you license your contribution under it and confirm you have the right to.

[AGENTS.md](AGENTS.md) holds the repository rules, for human and agent contributors alike.

## Issues

Search the existing issues first. Each issue has a native type (`Feature`, `Task` or `Bug`) and exactly one priority label: `P0`, `P1` or `P2`.

## Pull requests

- Reference the one issue the pull request resolves (`Fixes #123`), and keep to that outcome.
- Add or update a design rule on its subject page in [docs/decisions/](docs/decisions/) in the same pull request, creating a page for a new subject.
- Report the commands you ran and their results.
- Never include credentials, secrets, personal data or private source.

## Develop

Node 26.15.0 with pnpm ([design reference](docs/decisions/tooling.md#language-and-tooling)). Run `corepack enable && pnpm install`, then:

| Command             | What                                                      |
| ------------------- | --------------------------------------------------------- |
| `pnpm assetgrove …` | Runs the CLI from the TypeScript sources.                 |
| `pnpm build`        | Compiles to `dist/` for the package.                      |
| `pnpm check`        | Biome (format and lint) and the type check.               |
| `pnpm format`       | Applies Biome's formatting.                               |
| `pnpm test`         | The change suite, offline, with a scripted provider.      |
| `pnpm test:release` | The release files under `test/release/`.                  |
| `pnpm test:all`     | Both suites, as the release suite runs them.              |
| `pnpm test:real`    | The opt-in real-provider checks; they skip without a key. |

### Git LFS

A clone fetches only what `.lfsconfig` includes: test fixtures and docs. `bench/` and new folders stay pointers. Fetch one: `git lfs pull -I "bench/<name>/**" -X ""`. Results and images that a doc cites live in `bench/<name>/`. `pnpm check` caps the default fetch (`scripts/lfs-budget.ts`).

Docs whose commands a test runs:

- [docs/quick-start.md](docs/quick-start.md) is timed on every release ([docs/release.md](docs/release.md#the-timed-quick-start)). Its shell blocks run in order, as written. A line ending in `# timed-run: <id>` runs its scripted equivalent in `scripts/quick-start.ts`.
- The key steps in [docs/keys.md](docs/keys.md), [docs/quick-start.md](docs/quick-start.md) and [docs/testing-hosts.md](docs/testing-hosts.md) carry the ids of `keyRecipe` in `src/keys.ts`; `test/release/keys.test.ts` checks they agree.
- [docs/launch-guide.md](docs/launch-guide.md) runs in `test/release/launch-guide.test.ts`, on the files in `docs/examples/launch/`, and in the Godot pack's `test/launch-guide.test.ts`.

Skills follow the Agent Skills format. `test/skills.test.ts` checks those under `skills/` and the skill `init` writes:

- The front matter is strict YAML, and its `name` matches the folder (`a-z`, `0-9` and `-`, at most 64 characters).
- The `description` is at most 1,024 characters.
- `SKILL.md` stays under 500 lines and about 5,000 tokens. It holds what every request needs; detail goes in `references/`, one file per task, each linked from `SKILL.md`. A file over 100 lines has a `## Contents`.
- Each command has one `### <name>` section, in the reference of its task. It names exactly its flags, its MCP tool and that tool's arguments. `references/commands.md` lists every command by file. A new command or flag updates the skill in the same change.

Before a release that changes a skill, run `claude plugin eval . --no-publish` by hand from the repository root with Claude Code 2.1.269 or later. Check the `load-*` graders for missed or extra skills and compare the `task-*` answers and scores with and without the plugin in `evals/results/`. The run uses your Claude account. The cases need no Assetgrove provider keys or game files. Keep the default tool restrictions.

Add cases as `evals/<name>/case.yaml`. `pnpm test` checks their structure and coverage offline.

### Scripts

A file belongs in `scripts/` only when at least one of these calls it:

- a `package.json` script, in core or a pack;
- a workflow under `.github/workflows/`;
- a test;
- a command that a doc tells a person to run, in `docs/`, a README, `AGENTS.md` or this file.

A one-off bench or probe does not belong in the repository; its results may stay in `bench/<name>/` while a doc cites them. A kept script reads no `PENDULUM_*` variable, and reads model keys by the names [docs/keys.md](docs/keys.md) gives.

# Contributing to Assetgrove

Until 1.0, Assetgrove does not take pull requests from outside contributors: the design is still changing quickly. Tell us instead:

- **A bug:** [open a bug report](https://github.com/clockgrove/assetgrove/issues/new?template=bug.yml).
- **A feature request:** [open a feature request](https://github.com/clockgrove/assetgrove/issues/new?template=feature.yml).
- **A question, feedback or an idea to talk through:** [GitHub Discussions](https://github.com/clockgrove/assetgrove/discussions).
- **A suspected vulnerability:** report it privately, as [SECURITY.md](SECURITY.md) describes.

Never paste a key, a token or private art in any of them.

Assetgrove is licensed under the [MIT License](LICENSE). Contributions are accepted under the MIT License: by opening a pull request you agree that your contribution is licensed under it, and you confirm that you have the right to license it so.

Read [AGENTS.md](AGENTS.md) for the repository rules; they apply to human and agent contributors alike.

## Issues

Search the existing issues first, then open one with the bug or feature form; blank issues are off. Each issue has a native type (`Feature`, `Task` or `Bug`) and exactly one priority label: `P0`, `P1` or `P2`.

## Pull requests

- Reference the issue the pull request resolves, for example `Fixes #123`, and keep it to that one outcome.
- Report the commands you ran and their results.
- Never include credentials, secrets, personal data or private source in an issue, a pull request or a commit.

## Develop

Node 24 with pnpm ([docs/decisions.md](docs/decisions.md#language-and-tooling)). `corepack enable && pnpm install`, then:

- `pnpm assetgrove …` runs the TypeScript sources directly; `pnpm build` compiles to `dist/` for the package.
- `pnpm check` runs Biome (format and lint) and the type check; `pnpm format` applies Biome's formatting.
- `pnpm test` runs the change suite offline with a scripted provider and calls no real model. `pnpm test:release` runs the release files under `test/release/`, and `pnpm test:all` runs both, as the release suite does.
- `pnpm test:real` runs the opt-in real-provider checks, which skip without a key.

Docs whose commands a test runs:

- [docs/quick-start.md](docs/quick-start.md) is timed on every release from the packed release ([docs/release.md](docs/release.md#the-timed-quick-start)): its shell blocks run in order, as written, and a line ending in `# timed-run: <id>` runs its scripted equivalent in `scripts/quick-start.ts`.
- The key steps in [docs/keys.md](docs/keys.md), [docs/quick-start.md](docs/quick-start.md) and [docs/testing-hosts.md](docs/testing-hosts.md) carry the ids of `keyRecipe` in `src/keys.ts`, and `test/release/keys.test.ts` checks that they agree.
- [docs/launch-guide.md](docs/launch-guide.md) runs in `test/release/launch-guide.test.ts` (its `init`, the example's profile merge, its LFS step, `stage-source`, `pick` and `import`, on the files in `docs/examples/launch/`) and in the Godot pack's `test/launch-guide.test.ts`, with the pack loaded.

## Security

Report a suspected vulnerability privately, as [SECURITY.md](SECURITY.md) describes, never in a public issue or pull request.

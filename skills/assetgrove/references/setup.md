# Setup, keys, settings and packs

Read this to set up a project for someone who knows Assetgrove, fix a missing prerequisite or key, propose settings, add a pack or run the server. With someone new, follow [first-run.md](first-run.md) instead. Options as `--help` prints them; the "MCP tool" line gives the tool and its arguments.

## Contents

- [Set up a project](#set-up-a-project)
- [A conflict when you run `init`](#a-conflict-when-you-run-init)
- [Keys](#keys)
- [Packs](#packs)
- [Commands](#commands): [`doctor`](#doctor), [`init`](#init), [`keys`](#keys), [`settings`](#settings), [`settings change`](#settings-change), [`extensions`](#extensions), [`extensions add`](#extensions-add), [`extensions setup`](#extensions-setup), [`mcp`](#mcp)

## Set up a project

1. Run `doctor`. While `ready.now` is false, run `ready.fixes` in order.
2. `init --preview` lists every change and writes nothing; `init` makes them. Choose `--profile-preset` by the work: `sprite-32` or `sprite-64` for sprites, `painted` for stills and scenes, `model-3d` for 3D.
3. Follow the `steps` it returns: the key recipe for the harness, one `settings_change` for the caps, every provider's `limits` and the settings step's `rates`, then `spend check`. A limit's `provider` is one of the settings step's `providerIds` (`vercel-ai-gateway` with no settings file). A paid command run before any is declared exits 2 `route_unavailable`, and `error.providerIds` are the ids to declare.
4. Draft the bible with the person from `bibleQuestions`. Tell them what `providers` says each service receives, its pages and its limits, as given.
5. `bible describe` it, write a brief, `plan`, show the plan, and `apply` once they approve ([images.md](images.md#a-still-from-a-fresh-bible)).

## A conflict when you run `init`

`conflicts` lists files `init` would write but found different, so it writes nothing.

- Packaged skills in `.claude/skills` and `.agents/skills` are refreshed automatically, including any files you edited. The same art guide from `npx skills add` points to the project bible.
- **`profile.json` or `BIBLE.md`:** the game is already set up, and these are the person's. Leave them. `--overwrite` replaces every conflicting file, so don't use it while either is listed.

## Keys

Keys come only from the server's environment, never your shell or a file in the game. When one is missing, tell the person their next step, not only that it is missing: the provider's `keyUrl`, then the key step from `init` for their harness. The person enters it; `doctor` over MCP says whether the server sees each (`keySeen`). [Keys](https://github.com/clockgrove/assetgrove/blob/main/docs/keys.md) has each harness's recipe.

| Variable | For |
| --- | --- |
| `VERCEL_AI_GATEWAY_API_KEY` or `OPENROUTER_API_KEY` | Pictures, video and model checks |
| `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` | Cloudflare AI Gateway for images, checks, planning, audio and video |
| `TRIPO_API_KEY` | The 3D calls of `character-3d` and `prop-3d` |
| `STABILITY_API_KEY`, `ELEVENLABS_API_KEY` | Sound |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | Those direct providers, when the settings configure them |

A provider's `keyEnv` renames its variable. Cloudflare’s `accountIdEnv` renames the account ID variable. Use Unified Billing, enable zero retention on the gateway and check model support. Catalog calls disable logging. A dry run needs none, nor does `--provider-script <module>`, which answers every model call from a module whose default export is `{ image, vision }`: free and unrecorded, but `--cap` still applies and a person approves the script once.

## Packs

For `godot`, `icons` and `tiles`, `extensions add <name>` installs the package and proposes listing it in settings. If it returns a confirmation command, wait for the person to run it, then repeat `extensions add <name>`. Once listed, each add copies the installed skill into both project skill folders and runs any setup. `extensions setup <name>` only repeats setup for packs that declare it. `extensions` lists loaded packs and download sizes.

## Commands

### `doctor`

```text
doctor [--profile <profile.json>] [--target <target directory>] [--offline] [--remote] [--harness <harness>] [--providers <adapterId,...>] [--json]
```

Run before `init`. Returns `prerequisites` `{id, status, blocks, detail, fix}`: `status` `ok`, `missing` or `unsupported`; `blocks` `now` (for `init`), `push` (`git-lfs-hooks`: init's `lfsHooks`), `pack:<package>` or `provider:<id>`; `fix` `null` when ok. Ids: `git-repository`, `git-lfs`, `git-lfs-hooks`, `node`, `pack:<package>`, `provider-key:<id>`, `host:<host>` (a pack's download origin; `--offline` skips). An unloadable pack stops nothing.

Also `server` `{from, startedAt, version}` (`from: "cli"`: the shell's, not the server's), `harness` `{id, source}` and `keys` `{provider, keyEnv, keySeen, signUpUrl, keyUrl, fix}` (`--providers` adds unlisted adapters), never a key's value; `fix` names `key:<harness>.plugin-registered` and its reconnect.

`--profile` adds `findings` `{code, path, line?, problem, correction, presets}` and `errors` (failed preset doctors). Codes: `lfs-rules-outdated` (run `init` again), `provider-account` (plan refused or unreadable) and `restricted-media-tracked` (private or local media in public repositories). `--remote` (network; profile defaults to the target's) adds `storage-cold` (a store lacks the current version), `storage-denied` and `storage-remote-failed`; it conflicts with `--offline` (exit 2). Prerequisite `storage-cache` reports the cache's size against its limit.

`ready` `{now, blocking, fixes}`: `now` false if a `now` prerequisite fails, exiting 2 `not_ready`; `fixes` ordered. `later` `[{id, blocks, fix}]`: the others failing. No model call; read-only.

MCP tool: `doctor`, arguments `profile`, `target`, `offline`, `remote`, `harness`, `providers`.

### `init`

```text
init --directory <target> [--profile-preset <id>] [--style-preset <id>] [--world <name>] [--look <file.json>] [--real-subjects] [--lfs-hooks] [--harness <id>] [--providers <adapterId,...>] [--overwrite] [--git-only] [--preview] [--json]
```

Non-interactive, no model. `--world` defaults to the folder name. Writes:

- `.assetgrove/profile.json` from `sprite-32` (default; pixel, 32x32), `sprite-64` (smooth, 64x64), `painted` (stills, `fullFrame` scenes; no frame size) or `model-3d` (`character-3d`, `prop-3d`; `model3d` budgets, no `animationFamily`).
- `.assetgrove/art-direction/BIBLE.md` and its presets from `cozy-storybook` (default), `flat-cartoon-kids` or `dark-gritty-isometric`; `--real-subjects` sets `axes.realism` for real subjects (returns `realism`); `--look <file.json>` keys win (returns `fromLook`, `fromPreset`); refusals name `field`.
- The prompt template, `assetgrove-art-direction`, `assetgrove-make` and `assetgrove` skills, `.gitignore` rules and `<library.root>/.gitattributes` (Git LFS, `text eol=lf`, union-merge).

`--git-only` adds only missing lines to the project's `.gitignore` and the library's `.gitattributes`, and touches no other file. Use it for `lfs_required`.

Idempotent. Exit 2, writing nothing: `invalid_input` (`conflicts`: differing files) without `--overwrite`, `key_tracked`, `git_required` outside Git. Writes only `files` and, with `--lfs-hooks`, the repository's own Git LFS hooks; never commits. `--preview` writes nothing: `files` statuses become `would-*`, `unchanged` or `conflict` (would refuse); `apply` is the real call.

Returns:

- `defaults`: options init filled; `harness` `{id, source}` (`CLAUDE_CODE_REMOTE=true`: `claude-code-cloud`); `steps` (`{id, status, detail}`): guard, files, accounts, Git LFS, its key recipe, `paid-runs`, `settings` (`settings_change`, limit `provider` from `providerIds`; the person adds `suggestedRoles`, `suggestedRoutes`), `spend-check`, notices.
- `bibleQuestions`; `audioQuestions` for `audio.loudness` (no default); `providers`: each provider's `signUpUrl`, `keyUrl`, `limitKinds`, `keySeen`, routes and `receives` (by `sentKinds`); `adapters` of listed packs (ids `--providers` accepts), `packSettings` (never written), `files`, `delegation`.

MCP tool: `init`, arguments `directory`, `profilePreset`, `stylePreset`, `world`, `look`, `realSubjects`, `lfsHooks`, `harness`, `providers`, `overwrite`, `gitOnly`, `preview`.

### `keys`

```text
keys [--harness <harness>] [--providers <adapterId,...>] [--config <file>] [--json]
```

CLI only, at a terminal (else exit 2). Only a person runs it, since a key must never pass through you: asks for each key `doctor` lists, hidden, and registers the server with them for `--harness` (`claude-code` default, `copilot-cli`, `codex`). Returns `config`, `keys`, `reconnect`; never a value.

### `settings`

```text
settings <path|show|check> [--json]
```

Changes nothing.

- `path`: the settings file, whether it exists, and the config and state directories. When `ASSETGROVE_CONFIG` names a missing file, this command, `doctor` and `status` report `missingConfig` with `path`, `exists`, `format` and `fix`.
- `show`: the settings with every default filled; per provider, the key variable's name and whether it is set, never a key.
- `check`: per provider, key present, limit declared and verified, `settle` (`reported` or `declared`) and `reconcile` (`lookup` or `unavailable`). A reading in credits gives `balance` and `unit`; without `usdPerCredit` it is not counted as USD and verifies no limit. A refused environment variable is listed; no provider is read.

MCP tool: `settings`, argument `action`.

### `settings change`

```text
settings change [--run-usd <usd>] [--daily-usd <usd>] [--work-item-usd <usd>] [--limit <provider=id,kind=kind,...>...] [--rate <provider=id[,usdPerCredit=usd]>...] [--allow-environment <variable>...] [--acknowledge-holds <hold>...] [--acknowledge-blobs <blob>...] [--ffmpeg <path>] [--extension <package>...] [--store <name>=<json>...] [--use-store <name>] [--runs-archive <automatic|explicit>] [--json]
```

Proposes a change to the developer settings. Only a person confirms it, and it writes all or none: caps, providers' `limit`s, `environment.allow`, `audio.ffmpeg`, `spend.acknowledgedHolds`, `keyGuard.acknowledgedBlobs` and `extensions` packages.

- `--rate`: `provider=<id>[,usdPerCredit=<usd>]` (tool: `rates`) writes `providers.<id>.usdPerCredit`; blank: `notWritten`, spend stays in credits.
- `--extension`: shows each package's version; listed ones are `unchanged`.
- `--store`: `<name>=<json definition>` (tool: `stores`, entries `{name, uri, access?, auth}`) writes `storage.stores.<name>`; `--use-store <name>` (tool: `useStore`) writes `storage.store` as `{ "use": "<name>" }`. A definition without a fitting `auth` exits 2 before asking.
- `--runs-archive` (tool: `runsArchive`) sets `storage.runs.archive`. Only a person confirming `settings change` can enable `automatic` for a writable store selected by `storage.runs.use`. Uploads include private prompts and rejected candidates as runs progress. With `explicit` (the default), only `runs push` uploads a run.
- `--limit` per provider: `provider=<id>,kind=<kind>[,usd=<usd>][,period=<period>][,acceptUnlimited=true]` (tool: `limits`, entries with those keys). `kind` is `key-budget`, `team-budget`, `project-hard-limit`, `workspace-limit`, `prepaid` or `unlimited`. `unlimited` without `acceptUnlimited` goes under `notWritten`.
- An MCP form writes what the person submits; otherwise it exits 8, saving the request for `assetgrove confirm <hex>`: `error.confirmation` has `fields` (paths) and `request` (lines shown). Headless, it exits 8 and writes nothing.
- An unknown provider, hold id, variable or package (unresolved, or of an `api` core does not load) exits 2 before asking.
- A write changes only those fields, each with a `confirmedBy` entry. Returns `{id, method, path, written, notWritten, unchanged}`.

MCP tool: `settings_change` (marked as requiring the person), arguments `runUsd`, `dailyUsd`, `workItemUsd`, `limits`, `rates`, `allowEnvironment`, `acknowledgeHolds`, `acknowledgeBlobs`, `ffmpeg`, `extensions`, `stores`, `runsArchive`, `useStore`.

### `extensions`

```text
extensions [--json]
```

Lists core, then each loaded extension: `{name, package, version, entry, kinds, presets, adapters}`, `downloads` (`{path, bytes}`). A listed package missing, declaring another `api` or with a Git-tracked entry fails every command (exit 2). See [docs/extensions.md](https://github.com/clockgrove/assetgrove/blob/main/docs/extensions.md). Local.

MCP tool: `extensions`, no arguments.

### `extensions add`

```text
extensions add <name> [--run-usd] [--daily-usd] [--work-item-usd] [--limit...] [--rate...] [--allow-environment...] [--acknowledge-holds...] [--acknowledge-blobs...] [--ffmpeg] [--json]
```

Installs the newest `@clockgrove/assetgrove-<name>` core loads (lockfile's package manager), lists it by one `settings change` with these options, which only a person confirms, then copies its skill and runs any setup. After terminal confirmation, repeat the add to finish. Exit 2 for unknown names or versions, 8 unaccepted (unlisted), 4 `install_failed`. Returns each step's outcome.

MCP tool: `extensions_add` (marked as requiring the person), arguments `name`, `runUsd`, `dailyUsd`, `workItemUsd`, `limits`, `rates`, `allowEnvironment`, `acknowledgeHolds`, `acknowledgeBlobs`, `ffmpeg`.

### `extensions setup`

```text
extensions setup <name> [--json]
```

Runs loaded extension `<name>`'s setup: hash-pinned files land in `<stateDir>/models` (mismatch: exit 4); progress: stderr (`{event, file, downloaded, total}` with `--json`). Returns `setup: [{file, bytes, sha256, path, seconds}]`, `totalBytes`. Unknown names or no setup exit 2. Free.

MCP tool: `extensions_setup`, argument `name`.

### `mcp`

```text
mcp [--read-only] [--target <dir>] [--work-item <label>] [--provider-script <module>]
```

Serves one MCP tool per command but `mcp` over stdio. Each tool returns its command's JSON document as `structuredContent`, with `isError` when not ok and `form` when it asked a person (`accepted`, `declined`, `cancelled`, `unanswered`, `unavailable`). File paths are local to the server.

- A paid call with a `progressToken` gets `notifications/progress` at least once per job. A run survives a dropped client; repeating the request resumes it.
- A call still going after 45 s answers `running: true`: `taskId`, `runs`, `collect` (`runs_result`).
- A paid call whose request declares the MCP tasks extension (`io.modelcontextprotocol/tasks`) answers at once with a task under the same `taskId`; the task ends with the call's result, its status message follows the run, and `tasks/cancel` stops the run as a stop does (no new paid call; repeating the request resumes it and pays nothing twice).
- Serves the library of `--target` (default the Git top level) as `asset://<game>/` resources, with subscriptions.
- `--read-only` serves only tools that never write, pick or spend.
- A refused TLS or proxy variable never stops the server; key-sending tools exit 2 with `error.fix`.

Stdout carries the protocol; logs go to stderr.

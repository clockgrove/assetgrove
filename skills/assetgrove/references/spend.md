# Spending, confirmations and runs

Read this for what something costs, caps and holds, confirming several runs at once, what a delegation allows, or the state of a run. Nothing here spends. Options as `--help` prints them; the "MCP tool" line gives the tool and its arguments.

## Contents

- [Caps and limits](#caps-and-limits)
- [Several runs, one yes](#several-runs-one-yes)
- [Delegation](#delegation)
- [Find earlier work](#find-earlier-work)
- [A long call](#a-long-call)
- [Commands](#commands): [`estimate`](#estimate), [`spend`](#spend), [`spend batch`](#spend-batch), [`spend reconcile`](#spend-reconcile), [`confirm`](#confirm), [`status`](#status), [`runs list`](#runs-list), [`runs show`](#runs-show), [`runs declare-grant`](#runs-declare-grant), [`runs status`](#runs-status), [`runs result`](#runs-result)

## Caps and limits

- The developer settings hold `caps.runUsd` (one run), `caps.dailyUsd` (the last 24 hours) and `caps.workItemUsd`. `--cap`, a run options file's `capUsd` and a command's own lower default may only lower the run cap; `capSource` names which applied. A profile's `spend.dailyLimitUsd` and `spend.workItemLimitUsd` lower the other two.
- Name the work item with `--work-item` or `ASSETGROVE_WORK_ITEM`. Without one, only the daily cap applies across runs.
- Every paid call is recorded in `<stateDir>/spend.jsonl`. One that would cross a cap exits 3, and so does a forecast over one. `--dry-run` shows what is left under each.
- Each paid provider needs a declared `limit`, else exit 3 `provider_limit_undeclared`. `spend check` compares it with the provider's balance.
- Quote spend in the units reported: credits as credits, an `estimated` dollar figure only as a list-price estimate. Never convert credits yourself.
- `settings change` proposes a new cap or limit or clears a hold. Only a person confirms it.

## Several runs, one yes

`spend_batch` asks once for a list of runs. List only runs that can be planned now: one that needs a pick, or another run's result, is confirmed later. After the yes, call every listed run before any pick.

## Delegation

The developer may set `delegation` (`{by, scopes, note?}`) by editing the settings; `settings change` cannot write it. `init`, `doctor` and `settings show` show it. Within a scope, your own call answers a confirmation that would otherwise ask a person, and the record says so (method `delegated`, `delegatedBy`, `scope`, `client`, `selfReported: true`).

- `spend`: spend confirmations. Every cap and limit still applies.
- `pick`: `pick`, a turnaround pick and `pick_batch`. Name the candidate in each, else exit 2. A pick with `--labels` still needs the person.
- `command`: the exact hash of a gated command (a validator, a material command, a provider script, a pack's tool), for that run only.

Never delegated: `approve`, `library adopt`, `card accept`, `write-families`, bible and spec edits, a borderline prompt-policy answer, `settings change`, `storage share`, `storage prune --apply` and `runs remove --apply`. Headless settings are an operator's, for CI; never set them. See [delegation](https://github.com/clockgrove/assetgrove/blob/main/docs/settings.md#delegation).

## Find earlier work

`status` lists what is open, which leaves out a run that was picked, even one whose pick went to another copy of the project. When it doesn't show what the person remembers:

1. `runs list` shows every run, newest work included; `runs list --remote` shows archived ones.
2. `runs show <run id>` takes the bare id (`r-…`, not a path). It returns a large document, so read only what you need: `record.spec`, `record.candidates[].reasons` for the checks, and `record.picked`.
3. Its pictures are in the run's folder under `.assetgrove/runs/`. Use the folder in this project: paths stored in the record can point at where it was made.

Runs are not in Git, so one made in another clone or a finished cloud session is only there, or in the archive.

## A long call

A call still going after 45 s answers `running: true` with `taskId` and `collect`. Call `runs_result` from `collect` until it returns the call's result; `runs_status` says where it stands. Nothing is paid again. Don't repeat the call, poll a shell or read its files.

## Commands

### `estimate`

```text
estimate <command> [--args <json>] [--work-item <label>] [--provider-script <module>] [--json]
```

Runs a paid command's plan step, returning its dry run's JSON under its name. `--args` holds its tool arguments. The digest is the request's sha256. A forecast exceeding a cap exits 3. A free or unknown command, or one free under these settings, exits 2.

MCP tool: `estimate`, arguments `command`, `args`, `workItem`.

### `spend`

```text
spend <status|check> [--provider <id>] [--work-item <label>] [--profile <profile.json>] [--provider-script <module>] [--json]
```

- `status`: the ledger (`<stateDir>/spend.jsonl`), the caps, the last 24 hours' and the work item's spend, each limit's `credits` and `spentEstimatedUsd` (the part of its spend that is a list-price estimate, when some is), each spend hold, whether acknowledged, with `next` (what clears it), and `expiredLookups`. `--profile` adds its limits and `project`: `{target, projectLimitUsd, spentUsd, remainingUsd, forecastUsd}`, `null` without `spend.projectLimitUsd`.
- `check`: per provider (`--provider` narrows it), whether a limit is declared and verified: a `prepaid` limit with `usd` by a balance, a `key-budget` by OpenRouter's key. Cloudflare prepaid credit is declared only. Calls settle at reported cost or catalog prices without a lookup. A contradiction exits 3 `provider_limit_mismatch`. `--provider-script` names the scripted provider's module.

Spends and writes nothing.

MCP tool: `spend`, arguments `action`, `provider`, `workItem`, `profile`.

### `spend batch`

```text
spend batch <file.json> [--provider-script <module>] [--json]
```

One spend confirmation for a JSON list of paid runs, `{command, args}` each as `estimate` takes. Accepting spends nothing; call each of `runs` before any pick. Each runs once unasked, under every cap; `run.json` names the batch. A changed run asks alone. `entry` names a run refusing the list.

MCP tool: `spend_batch`, arguments `runs`.

### `spend reconcile`

```text
spend reconcile [--provider-script <module>] [--json]
```

Retries each pending lookup of unreported per-call costs in `<stateDir>/reconcile.jsonl`. A ledger-provider gap above the margin appends a spend hold: paid commands exit 3 `spend_hold` until acknowledged. Lookups unanswered past `reconcile.pendingMaxAgeHours` fail. Paid runs retry them first. Spends nothing. See [docs/settings.md](https://github.com/clockgrove/assetgrove/blob/main/docs/settings.md#reconcile).

MCP tool: `spend_reconcile`, no arguments.

### `confirm`

```text
confirm <hex> [--json]
```

Confirms a pending spend, pick, write, policy, command or settings request at a terminal. Only a person runs it.

- Spend, pick, write and policy requests write `<configDir>/confirmations/<hex>.json`. A pick with no candidate asks which one.
- A policy request is a borderline prompt-policy answer, which only a person clears.
- A command a file names (a validator, a material command, a provider script) writes `<configDir>/approvals/<hex>.json`. Headless settings ignore these: list the hash in `commands.approved` instead.
- A settings request writes its fields into the settings file.

What it shows is rebuilt from what the id hashes. Without a TTY, a pending request, or a request that still makes that id, it exits 2. A decline exits 8 `confirmation_declined`. CLI only.

### `status`

```text
status [--target <dir>] [--json]
```

Where the project stands, for a new session to pick it up: `subjects` with each one's picked look (its identity lock, `null` until a turnaround is picked), `approved` assets, `openRuns` (running, interrupted, failed, or staged with no pick), `holds` and `today`'s spend as `spend status` gives them, and `lessons`. Each open run lists `previews` and `next` (`resume`, `pick`, `wait`, or `change-spec` when every candidate failed). Each hold names the tool a person clears it with. `pickedRuns` lists `runId`, `candidate` and the `target` it was written to. A lesson is a candidate its checks rejected (`failed` check ids and reasons) or a person rejected in `review` (text only under `sharedText`). `fixedBy` is the later run of the same kind, subject, asset and animation family whose candidate was picked, with the spec paths that `changed`; other later runs are listed under `laterRuns`. A record that cannot be read is listed under `problems` (the bible's under `bibleProblem`). `--target` defaults to the Git top level. Read-only and free.

MCP tool: `status`, argument `target`.

### `runs list`

```text
runs list [--runs <dir> | --remote] [--json]
```

Lists each run directory under `--runs` (default `.assetgrove/runs`) with its command, digest, `status` (`running`, `finished`, `failed` or `interrupted`), times, attempts, call count, forecast and cap. Read-only.

Use `--remote` without `--runs` to list archived runs by ID, latest archive time, size in bytes, candidate count and whether a candidate was picked. Missing objects mark a run incomplete.

MCP tool: `runs_list`, arguments `runs`, `remote`.

### `runs show`

```text
runs show <r-16hex> [--runs <dir>] [--json]
```

Shows one run: its `request`, `state`, `record` and each journaled call's operation, provider, model and cost, with `credits` for a call metered in credits (its dollars then marked an estimate from list prices when `costSource` is `estimate`). Unknown id exits 2. Read-only.

MCP tool: `runs_show`, arguments `run`, `runs`.

### `runs declare-grant`

```text
runs declare-grant <run directory> --route <provider:operation:model> --by <name> [--json]
```

Leave this to the person. They set the missing output grant in developer settings, copy the exact route from the pick refusal and declare it under their name. Retry the same pick. Existing grants and media stay unchanged.

### `runs status`

```text
runs status <id> [--json]
```

Where a `running: true` call stands: `status` (`working`, `completed`, `failed`), `runs`, and `notKept` (`path`, `message`) when its result could not be kept on disk. Read-only.

MCP tool: `runs_status`, argument `id`.

### `runs result`

```text
runs result <id> [--json]
```

Returns that call's result, or `running: true` after 40 s. Never pays.

MCP tool: `runs_result`, argument `id`.

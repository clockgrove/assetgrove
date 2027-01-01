# Commands, MCP and settings

## In-memory generation

`@clockgrove/assetgrove-make` ships separately from the extension packs. The root build tools compile the shared request constructors, dispatch, gateway adapters and marking code from source so CLI users need no second install. The library build checks external imports against its manifest to keep authoring dependencies out.

A runtime caller provides its own keys, clock, cancellation and price bounds. It reserves a single call against its cap in memory. The CLI keeps its settings, ledger, journal and run policy around the shared call. Only the caller can decide whether to spend again, including on vision. Provider receipts stay distinct from estimates because a timeout can leave a charge unsettled. Prompt and reference provenance stays with the caller. The library strips private metadata before sending pictures and writes a fresh AI source mark so provider XMP cannot carry prompt text into it. Generation conveys no approval.

## A reader's thinking level is the caller's choice

`readPicture` takes `reasoning` as the AI SDK's portable levels, so one setting works for every reader instead of an option per provider. Assetgrove sets no default. Unset leaves the model's own level, because how much thinking a question needs depends on the question, and lowering it unasked could make answers worse. Vercel and OpenRouter get the level through the SDK. Cloudflare gets `reasoning_effort`, with `minimal` sent as `low`, the lowest thinking level Cloudflare lists for its one chat model. Provenance records the level asked for.

## CLI contract

Keep command specs in a static list grouped in help order so CLI and MCP load the same commands together. A contract test checks every exported spec occurs once and every listed spec has an export.

Every command follows one contract, so scripts and agents drive Assetgrove without parsing prose.

- With `--json`, stdout is one JSON document: `ok`, `exitCode`, `command` and, on refusal, `error` with `code` and `message`. Logs go to stderr. A command prompts only when stdin and stderr are a terminal.
- Exit codes are below. `EXIT` (`src/errors.ts`) maps every error code to its exit.
  - 0: success.
  - 1: internal error.
  - 2: invalid input, including `provenance_mismatch` ([provenance binding](provenance.md#provenance-is-bound-to-its-media)).
  - 3: spend refused by a cap or limit, including a dry-run forecast.
  - 4: provider error (`provider_error`, `install_failed`).
  - 5: QA found nothing.
  - 6: written output rejected, such as by a validator or a hand-off, library or storage check.
  - 7: `license_refused`, with nothing written.
  - 8: a person must confirm (`confirmation_required`, `confirmation_declined`).
  - 9: `prompt_refused`.
- `--dry-run`, on every command that can spend, prints the planned calls and the forecast. It spends nothing and needs no key.
- `--provider-script` gives the developer settings' `scripted` provider its module, for offline runs. When no route names a scripted provider, the first call exits 2 `invalid_input` before any spend, so the script is never silently ignored.

## MCP server on the official SDK

`assetgrove mcp` is served by the official TypeScript MCP SDK, `@modelcontextprotocol/server`, over stdio. The SDK negotiates the protocol revision; hand-written protocol code would fall behind.

- Each tool's input schema is derived from its command's JSON Schema by `toolInputSchema` (`src/commands/runner.ts`). It drops the CLI-only properties (`providerScript`, `dryRun`, `routes`) and allows no other property.
- The tool handler validates arguments against that schema, so a bad argument returns the CLI's `invalid_input` result document with `isError` set, not a protocol error.
- The CLI validates its input without loading the SDK, so `--help`, `--version` and `ls` start fast. `inputValidator` builds AJV's `Ajv2020` with `ajv-formats`, at the versions and options the SDK's dist bundles, so both paths give the same messages.
- So `ajv` and `ajv-formats` are pinned to the SDK's bundled copies, read from the SDK's `dist/ajvProvider-*.mjs` (the SDK's `package.json` asks only for `ajv` `^8.17.1`). An upgrade of the SDK moves them too. Dependabot does not know this, so its updates to either must be held to the SDK's versions.

## Settings are validated with zod; command inputs stay JSON Schema

The developer settings file is validated with zod, pinned to the version `ai` already brings in. Its strict objects refuse unknown fields at every level and report every issue with its path. Command input schemas stay JSON Schema, because they are the published contract the skill reference and MCP clients read.

If `ASSETGROVE_CONFIG` names a missing file, only `doctor`, `status` and `settings path` use defaults for diagnosis. They explain how to restore valid settings so a typo cannot silently change spending policy.

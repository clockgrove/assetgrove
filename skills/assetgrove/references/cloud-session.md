# Claude cloud sessions

Read this when `doctor` says you are in a Claude cloud session, before any photo, paid step or confirmation.

`doctor`'s `harness.id` is `claude-code-cloud` in a Claude cloud session: Claude Code on the web or in the Claude app, often on a phone. `init` then gives that harness's key steps. The person has no terminal, so a confirmation over the CLI (exit 8) has nobody to answer it. Set the session up right after the first run's [set up](first-run.md#set-up). Keys and settings take effect only in a new session, which starts from a fresh clone: photos sent in the chat and `.assetgrove/runs/` stay behind.

## Your part, on the setup branch

1. Write `.mcp.json` from the `claude-code-cloud.mcp-server` step: add its `projectFile` entry to `mcpServers`, keeping any other server. It pins the version you run.
2. Merge the `claude-code-cloud.deny-rules` step's `rules` and `settings` into `.claude/settings.json`.
3. Commit and push; both go in the pull request.

## Their part, in the environment's settings

One step per message, in plain words, from `init`'s steps; offer screenshot help. Do step 1 of [an account](first-run.md#an-account) now for each provider that can take an attached key: a key added later costs another new session.

1. A budget on each key at its provider (`claude-code-cloud.key-budget`).
2. Each key as a network secret for its provider's `host`, type Bearer (`claude-code-cloud.network-secret`), never in the environment's variables. A provider that step says cannot take an attached key has no paid runs here.
3. Network access allowing each `claude-code-cloud.allowed-hosts` `rules.allowedHosts` entry, download hosts included. A blocked host fails with `CONNECT tunnel failed, response 403`; a failed download names its host.
4. The setup script (`claude-code-cloud.setup-script`). Draft its text for them to paste. It writes their settings with `keyAttached`, each key's budget as the provider's `limit`, and the caps they choose. No `environment.allow` is needed: with `keyAttached` Assetgrove holds no key, so the session's proxy is not refused.

Then: "Start one new session on this branch." Go on there with the first run's path. The script holds the caps and limits, so a `settings_change` changes only the current session.

## Confirmations from a phone

- **Forms.** In the new session the MCP tools show forms the person answers in the app: `settings_change`, `spend`, picks. Use them for every yes.
- **The setup script.** What it writes holds every session without a form. A `delegation` there (`{by, scopes}`, scopes `spend` and `pick`) lets your own call answer those confirmations. Offer it only when a form cannot reach them, say what each scope lets you do, and add it to the draft only if they ask.
- Never confirm for them: never run `confirm`, answer a form or change their settings yourself. Only the script they save writes them.

## Long calls

A call still going after 45 s answers `running: true` with `taskId` and `collect`. Call `runs_result` from `collect` until it returns the call's result; `runs_status` says where it stands. Nothing is paid again. Never repeat the call, poll a shell, read files or call `runs_list`.

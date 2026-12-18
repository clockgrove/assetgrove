# Claude cloud sessions

`doctor`'s `harness.id` is `claude-code-cloud` in a Claude cloud session: Claude Code on the web or in the Claude app, often on a phone. `init` then gives its key steps. With no terminal, a CLI confirmation (exit 8) has nobody to answer it. Set up right after the first run's step 1, before any photo, paid step or confirmation. Keys and settings take effect only in a new session, a fresh clone: chat photos and `.assetgrove/runs/` stay behind.

## Your part, on the setup branch

1. Write `.mcp.json` from the `claude-code-cloud.mcp-server` step: add its `projectFile` entry to `mcpServers`, keeping other servers. It pins your version.
2. Merge `claude-code-cloud.deny-rules`'s `rules` and `settings` into `.claude/settings.json`.
3. Commit and push; both go in the pull request.

## Their part, in the environment's settings

One step per message from `init`'s steps, in plain words; offer screenshots. Do the first run's step 5.1 now for each provider that takes an attached key: a later key costs another new session.

1. A budget on each key at its provider (`claude-code-cloud.key-budget`).
2. Each key as a network secret for its provider's `host`, type Bearer (`claude-code-cloud.network-secret`), never in the environment's variables. A provider that step says cannot take one has no paid runs here.
3. Network access allowing each `claude-code-cloud.allowed-hosts` `rules.allowedHosts` entry, downloads included. A blocked host fails with `CONNECT tunnel failed, response 403`; a failed download names its host.
4. The setup script (`claude-code-cloud.setup-script`). Draft it for them to paste: it writes their settings with `keyAttached`, each key's budget as the provider's `limit`, and their chosen caps. No `environment.allow` is needed: with `keyAttached` Assetgrove holds no key, so the proxy is not refused.

Then: "Start one new session on this branch." Go on there from step 2. Step 5's `settings_change` changes only this session; the script holds the caps and limits.

## Confirmations from a phone

- **Forms.** In the new session the MCP tools show forms answered in the app: `settings_change`, `spend`, picks. Use them for every yes.
- **The setup script.** What it writes holds every session without a form. A `delegation` there (`{by, scopes}`; scopes `spend`, `pick`) lets your call answer them. Offer it only when a form cannot reach them; say what each scope allows; add it only if asked.
- Never confirm for them: never run `confirm`, answer a form or change their settings. Only the script they save writes them.
- **Long calls.** A call still going after 45 s answers `running: true` with `taskId` and `collect`. Call `runs_result` from `collect` until it returns the call's result; `runs_status` says where it stands. Nothing is paid again. Never repeat the call, poll a shell, read files or call `runs_list`.

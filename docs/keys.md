# Keys

Assetgrove reads provider keys only from the server process's environment and never writes or prints one.

The agent holds a shell. These steps stop an over-eager or drifting agent, or text in shared files steering one, not an agent set on getting round them. The hard money limit is the provider's spend limit ([settings.md](settings.md#caps-and-ledger)).

Register the server at user scope with the key in its `env`, never in the project: the command line and `NODE_OPTIONS` cannot be defended from inside the process, so review project-scope harness config as code. The server is `<game>/node_modules/@clockgrove/assetgrove/dist/cli.js` ([quick-start.md](quick-start.md#1-install)), `<game>` being the game repository's absolute path. If a harness command changed, check its docs.

Each step's id is marked `key:<id>`. `init` returns the steps with your directories, your packs' key variables and fixed hosts filled in. Put every key you use in the server's `env`: `VERCEL_AI_GATEWAY_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `TRIPO_API_KEY`, `STABILITY_API_KEY`, `ELEVENLABS_API_KEY`.

After a `plugin-registered` step's reconnect, the `doctor` tool reports `keySeen` from the server's own process.

## Claude Code

- `key:claude-code.user-scope`: register at user scope with the key in the server's env:

  ```sh
  claude mcp add --scope user --env VERCEL_AI_GATEWAY_API_KEY=<key> assetgrove -- node <game>/node_modules/@clockgrove/assetgrove/dist/cli.js mcp
  ```

- `key:claude-code.plugin-registered`: a `sensitive: true` plugin `userConfig` option, kept in secure storage and substituted as `${user_config.<KEY>}` into the server's `env`. Set it in `/plugin` or with `claude plugin configure <plugin>@<marketplace> --values-stdin`. Reconnect: closing `/plugin` runs `/reload-plugins`; after the CLI or outside a terminal, restart Claude Code. Otherwise use `claude-code.user-scope` and disable the plugin's server.
- `key:claude-code.deny-read`: in `~/.claude/settings.json`, `Read(~/.claude.json)`, `Read(//<configDir>/**)` and `Read(//<stateDir>/**)` in `permissions.deny`, and the three paths in `sandbox.filesystem.denyRead`.
- `key:claude-code.deny-edit`: `Edit(//<configDir>/**)` and `Edit(//<stateDir>/**)` in `permissions.deny`. `//` marks an absolute path: use those `npx assetgrove settings path --json` prints, or copy `init --json`'s rules.
- `key:claude-code.no-provider-hosts`: keep `ai-gateway.vercel.sh`, `api.anthropic.com`, `api.openai.com`, `api.tripo3d.ai`, `api.stability.ai` and `api.elevenlabs.io` out of the sandbox network allowlist.
- `key:claude-code.shell-env`: do not export the key from a shell profile the agent's shell starts with.

Limits:

- Deny rules and the sandbox bind the harness's tools and shell, not other shells.
- The agent can still run Assetgrove's commands, within the caps.

## Claude Code, cloud

Setup and probe: [cloud-sessions.md](cloud-sessions.md).

- `key:claude-code-cloud.network-secret`: the key is a network secret; the provider sets `keyAttached: true`.
- `key:claude-code-cloud.plugin-registered`: the secret reaches a plugin's server too. Reconnect: a new session.
- `key:claude-code-cloud.allow-proxy`: a person allows the proxy once, in `settings_change`'s form.
- `key:claude-code-cloud.deny-rules`: deny rules and the sandbox in the repository's `.claude/settings.json`.
- `key:claude-code-cloud.config-outside-checkout`: settings outside the checkout; review `.mcp.json` as code.

Limits:

- A key in the environment's variables is unsupported for paid runs.
- The agent's shell can spend through the proxy, up to the provider's budget.

## GitHub Copilot CLI

- `key:copilot-cli.user-scope`: register in `~/.copilot/mcp-config.json` under `mcpServers.assetgrove`: `"type": "local"`, `"command": "node"`, `"args": ["<game>/node_modules/@clockgrove/assetgrove/dist/cli.js", "mcp"]`, `"tools": ["*"]` and the key in `"env"`.
- `key:copilot-cli.plugin-registered`: plugins declare no secret setting: use `copilot-cli.user-scope` and disable the plugin's server in `/mcp`. Reconnect: `/restart` or restart `copilot` (`/mcp reload` is undocumented).
- `key:copilot-cli.deny-read`: in `~/.copilot/settings.json`, set `sandbox.enabled: true`, `sandbox.userPolicy.filesystem.deniedPaths` to `~/.copilot/mcp-config.json` and `<configDir>`, and `sandbox.allowBypass: false` (its default `true` lets a blocked command re-run unsandboxed). Without this the agent's shell can read both; `--deny-tool read(...)` is not documented to cover the shell.
- `key:copilot-cli.shell-env`: as `claude-code.shell-env`.

Limits:

- The sandbox is off by default; until `copilot-cli.deny-read` is applied, the agent's shell can read `~/.copilot/mcp-config.json` and `<configDir>`.
- The agent's shell can reach the provider hosts.

## Codex

- `key:codex.user-scope`: register in `~/.codex/config.toml` under `[mcp_servers.assetgrove]`: `command = "node"`, `args = ["<game>/node_modules/@clockgrove/assetgrove/dist/cli.js", "mcp"]` and `env = { VERCEL_AI_GATEWAY_API_KEY = "<key>" }`.
- `key:codex.plugin-registered`: user config cannot set a plugin server's launch command. Turn it off, keying the plugin by its quoted `name@marketplace` (`[plugins."sample@test".mcp_servers.sample] enabled = false`), and use `codex.user-scope`. Reconnect: quit and restart Codex; there is no in-session reload.
- `key:codex.shell-sandbox`: keep the shell sandboxed, with `sandbox_workspace_write.network_access` off.
- `key:codex.shell-env-policy`: set `shell_environment_policy.ignore_default_excludes = false` (its default `true` passes `KEY`, `SECRET` and `TOKEN` variables to the shell), or filter the key variables by name in `shell_environment_policy.filters`.

Limits:

- The agent's shell can read `~/.codex/config.toml` unless the sandbox hides it, and reach the provider hosts with the network on.

## Other harnesses

- `key:other.user-scope`: register `node <game>/node_modules/@clockgrove/assetgrove/dist/cli.js mcp` in the harness's user-level config, with `VERCEL_AI_GATEWAY_API_KEY` in the server's `env`.
- `key:other.plugin-registered`: a secret plugin setting the harness substitutes into the server's env, else `other.user-scope`. Reconnect: restart the harness or reconnect the server.
- `key:other.shell-env`: as `claude-code.shell-env`.

Limits:

- Whatever the harness does not deny, the agent's shell can read, including the key's config file.

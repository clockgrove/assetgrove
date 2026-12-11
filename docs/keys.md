# Keys

Assetgrove reads provider keys only from the server process's environment. It never writes or prints a key.

The agent holds a shell. These steps stop an over-eager or drifting agent, and text in shared files that tries to steer one. They do not stop an agent set on getting round them. The hard money limit is the provider's: set a spend limit with the provider ([settings.md](settings.md#caps-and-ledger)).

Register the server at user scope, with the key in the server's `env`, never in the project. The command line and `NODE_OPTIONS` cannot be defended from inside the process, so review any project-scope harness config as code. The server is the bin installed in the game repository ([quick-start.md](quick-start.md#1-install)): `<game>/node_modules/@clockgrove/assetgrove/dist/cli.js`, where `<game>` is that repository's absolute path. If a harness command has changed, check the harness's docs.

Each step below has a stable id, marked `key:<id>`. `init` returns the same steps with your directories filled in. With packs in `extensions`, each recipe's first step names their adapters' key variables, and the Claude Code recipe adds their fixed hosts. Put every key you use in the server's `env` the same way: `AI_GATEWAY_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `TRIPO_API_KEY`, `STABILITY_API_KEY`, `ELEVENLABS_API_KEY`.

A plugin may register the server for you; then the plugin-registered step says how the key reaches it. `doctor` (the MCP tool) reports `keySeen` for the server's own process, so run it after the reconnect each step names.

## Claude Code

- `key:claude-code.user-scope`: register at user scope with the key in the server's env:

  ```sh
  claude mcp add --scope user --env AI_GATEWAY_API_KEY=<key> assetgrove -- node <game>/node_modules/@clockgrove/assetgrove/dist/cli.js mcp
  ```

- `key:claude-code.plugin-registered`: a plugin declares a `sensitive: true` option in `userConfig` and puts `${user_config.<KEY>}` in the server's `env`; the value goes to the platform's secure credential store. Set it with `/plugin configure <plugin>`, or `claude plugin configure <plugin>@<marketplace> --values-stdin` with a JSON object on stdin. Reconnect: closing `/plugin` runs `/reload-plugins`; after `claude plugin configure`, or outside an interactive terminal, restart Claude Code. A plugin without such an option cannot carry a key: use `claude-code.user-scope` and disable the plugin's server.
- `key:claude-code.deny-read`: in `~/.claude/settings.json`, deny reads of `~/.claude.json`, `<configDir>` and `<stateDir>`, in the tools and in the sandbox:

  ```json
  {
    "permissions": {
      "deny": ["Read(~/.claude.json)", "Read(//<configDir>/**)", "Read(//<stateDir>/**)"]
    },
    "sandbox": {
      "filesystem": { "denyRead": ["~/.claude.json", "<configDir>", "<stateDir>"] }
    }
  }
  ```

- `key:claude-code.deny-edit`: deny edits to `<configDir>` and `<stateDir>` in `permissions.deny`: `Edit(//<configDir>/**)` and `Edit(//<stateDir>/**)`. Use the absolute paths `npx assetgrove settings path --json` prints, or copy the filled-in rules from `init --json`; `//` marks an absolute path.
- `key:claude-code.no-provider-hosts`: keep `ai-gateway.vercel.sh`, `api.anthropic.com`, `api.openai.com`, `api.tripo3d.ai`, `api.stability.ai` and `api.elevenlabs.io` out of the sandbox network allowlist.
- `key:claude-code.shell-env`: do not export the key from a shell profile the agent's shell starts with.

Limits:

- Deny rules and the sandbox bind the harness's tools and the shell it starts. A shell outside them is not stopped.
- The agent can still run Assetgrove's commands; the caps and the provider's limit bound the spend.

## Claude Code, cloud

- `key:claude-code-cloud.secret-key`: the environment's setup supplies `AI_GATEWAY_API_KEY` as a secret.
- `key:claude-code-cloud.plugin-registered`: a plugin's server gets the key the environment's setup supplies as a secret (`claude-code-cloud.secret-key`); there is no plugin setting. Reconnect: start a new session after changing the secret.
- `key:claude-code-cloud.config-outside-checkout`: the setup writes the developer settings outside the checkout and points `ASSETGROVE_CONFIG` at the file. A `.mcp.json` in the checkout is project scope: review it as code and leave it uncommitted.

Limits:

- The key is in the session's environment, so the agent's shell can read it. The provider's cap is the limit.

## GitHub Copilot CLI

- `key:copilot-cli.user-scope`: register in `~/.copilot/mcp-config.json` with the key in the server's `env`:

  ```json
  {
    "mcpServers": {
      "assetgrove": {
        "type": "local",
        "command": "node",
        "args": ["<game>/node_modules/@clockgrove/assetgrove/dist/cli.js", "mcp"],
        "env": { "AI_GATEWAY_API_KEY": "<key>" },
        "tools": ["*"]
      }
    }
  }
  ```

- `key:copilot-cli.plugin-registered`: plugins have no sensitive setting, and the CLI's environment reaches the agent's shell too. Register at user scope (`copilot-cli.user-scope`) and disable the plugin's server in `/mcp`. Reconnect: `/restart`, or quit and start `copilot` again.
- `key:copilot-cli.shell-env`: do not export the key from a shell profile the agent's shell starts with.

Limits:

- The CLI has no read deny for the agent's shell: it can read `~/.copilot/mcp-config.json` and `<configDir>`, and reach the provider hosts.

## Codex

- `key:codex.user-scope`: register in `~/.codex/config.toml` with the key in the server's `env`:

  ```toml
  [mcp_servers.assetgrove]
  command = "node"
  args = ["<game>/node_modules/@clockgrove/assetgrove/dist/cli.js", "mcp"]
  env = { AI_GATEWAY_API_KEY = "<key>" }
  ```

- `key:codex.plugin-registered`: host config cannot set a plugin server's launch settings. Set `[plugins.<plugin>.mcp_servers.<server>] enabled = false` in `~/.codex/config.toml` and register it yourself (`codex.user-scope`). Reconnect: quit and start Codex again.
- `key:codex.shell-sandbox`: keep the shell sandboxed with the network off, so it cannot reach the provider hosts.
- `key:codex.shell-env-policy`: set `shell_environment_policy` so the key variables are not passed to the agent's shell.

Limits:

- The agent's shell may still read `~/.codex/config.toml` unless the sandbox hides it, and with the network on it can reach the provider hosts.

## Other harnesses

- `key:other.user-scope`: register `node <game>/node_modules/@clockgrove/assetgrove/dist/cli.js mcp` in the harness's user-level config, with `AI_GATEWAY_API_KEY` in the server's `env`.
- `key:other.plugin-registered`: use a secret plugin setting if the harness substitutes it into the server's env; otherwise register at user scope (`other.user-scope`). Reconnect: restart the harness or reconnect the server.
- `key:other.shell-env`: do not export the key from a shell profile the agent's shell starts with.

Limits:

- Whatever the harness does not deny, the agent's shell can read, including the config file that holds the key.

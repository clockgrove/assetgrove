# Keys

Assetgrove reads provider keys only from the server process's environment and never writes or prints one. The agent's `doctor` call confirms each key: `keys[].keySeen`, read in the server's process.

The agent holds a shell. These steps stop a drifting agent or text in shared files steering one, not a determined agent. The hard money limit is the provider's spend limit ([settings.md](settings.md#caps-and-ledger)).

Register the server at user scope with the key in its `env`, never in the project or on a command line: `npx assetgrove keys` asks for each key without echo. `NODE_OPTIONS` cannot be defended from inside the process, so review project-scope harness config as code. The server is `<game>/node_modules/@clockgrove/assetgrove/dist/cli.js` ([quick-start.md](quick-start.md#1-install)), `<game>` the game's absolute path.

Each step's id is marked `key:<id>`. `init` fills in your directories, packs' key variables and fixed hosts. A store's credentials are variables its `auth.env` names ([storage.md](storage.md#store-credentials)); they reach the server the same way, never in a file in the repository. Key variables: `VERCEL_AI_GATEWAY_API_KEY`, `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `TRIPO_API_KEY`, `STABILITY_API_KEY`, `ELEVENLABS_API_KEY`.

## Run archive credentials

For a [run archive](storage.md#run-archives) in a bucket, supply the variables named by the archive store's `auth.env`. Grant read access to the archive and list access under `runs/`. Add write access only on machines that run `runs push` or use [automatic archiving](storage.md#automatic-archiving). Neither mode needs deletion rights.

For [remote listing and removal reports](storage.md#removing-archived-runs), allow listing both `runs/` and `sha256/` under the archive root. Grant delete access there only to machines that apply confirmed reports. Uploads and confirmed removal also need list and write access under `runs/operations/` for coordination.

## Store credentials for pruning

[Storage prune](storage.md#prune-permissions) uses the selected store's existing credentials. Give a reporting session only list and read access. Reserve object deletion for the person applying the report. Keep permission to delete earlier versions out of both credentials.

## Review links

For a temporary store credential, name the variable holding its expiry in `auth.env.expiresAt`. The store credential signs [review links](storage.md#review-links). Rotating or revoking the signing credential ends every link it signed. Changing a local variable alone leaves the old credential valid.

## Claude Code

- `key:claude-code.user-scope`: run in your terminal, in the game repository; it asks for each key without echo and registers the server in `~/.claude.json`. Afterwards: quit and start Claude Code again.

  ```sh
  npx assetgrove keys --harness claude-code --providers <ids>
  ```

- `key:claude-code.plugin-registered`: a `sensitive: true` plugin `userConfig` option, kept in secure storage and substituted as `${user_config.<KEY>}` into the server's `env`. Set it in `/plugin` or with `claude plugin configure <plugin>@<marketplace> --values-stdin`. Afterwards: closing `/plugin` runs `/reload-plugins`; after the CLI, restart Claude Code. Otherwise use `claude-code.user-scope` and disable the plugin's server.
- `key:claude-code.deny-read`: in `~/.claude/settings.json`, `Read(~/.claude.json)`, `Read(//<configDir>/**)` and `Read(//<stateDir>/**)` in `permissions.deny`, and the three paths in `sandbox.filesystem.denyRead`.
- `key:claude-code.deny-edit`: `Edit(//<configDir>/**)` and `Edit(//<stateDir>/**)` in `permissions.deny`. `//` marks an absolute path: use those `npx assetgrove settings path --json` prints, or copy `init --json`'s rules.
- `key:claude-code.no-provider-hosts`: keep `ai-gateway.vercel.sh`, `openrouter.ai`, `api.anthropic.com`, `api.openai.com`, `api.tripo3d.ai`, `api.stability.ai` and `api.elevenlabs.io` out of the sandbox network allowlist.
- `key:claude-code.shell-env`: do not export the key from a shell profile the agent's shell starts with.

- Store credentials: `npx assetgrove keys` also asks, without echo, for each variable of each `keys` store in `storage.stores`, and writes them to the same `env`.

Limits:

- Deny rules and the sandbox bind the harness's tools and shell, not other shells.
- The agent can still run Assetgrove's commands, within the caps.

## Claude Code, cloud

Setup and probe: [cloud-sessions.md](cloud-sessions.md).

- `key:claude-code-cloud.key-budget`: first, a budget on each key.
- `key:claude-code-cloud.network-secret`: the key is a network secret, with `keyAttached: true`; `keys` refuses this harness.
- `key:claude-code-cloud.allowed-hosts`: network access allows the provider hosts.
- `key:claude-code-cloud.plugin-registered`: the secret reaches a plugin's server too.
- `key:claude-code-cloud.setup-script`: the setup script writes the settings, proxy allowed.
- `key:claude-code-cloud.deny-rules`: deny rules and the sandbox in the repository's `.claude/settings.json`.
- `key:claude-code-cloud.mcp-server`: the pinned server in `.mcp.json`; then a new session.

- Store credentials: the session holds them as environment variables only for a bucket-scoped credential on a versioned or locked bucket ([cloud-sessions.md](cloud-sessions.md#bucket-scoped-store-credentials)); `keys` refuses this harness.

Limits:

- A key in the environment's variables is unsupported for paid runs.
- Across sessions, only the key's budget limits spend.

## GitHub Copilot CLI

- `key:copilot-cli.user-scope`: `npx assetgrove keys --harness copilot-cli` writes `~/.copilot/mcp-config.json` `mcpServers.assetgrove`: `"type": "local"`, `"command": "node"`, `"args": ["<game>/node_modules/@clockgrove/assetgrove/dist/cli.js", "mcp"]`, `"tools": ["*"]` and the keys in `"env"`. Afterwards: `/restart`, or restart `copilot`.
- `key:copilot-cli.plugin-registered`: plugins declare no secret setting: use `copilot-cli.user-scope` and disable the plugin's server in `/mcp`. Afterwards: `/restart`.
- `key:copilot-cli.deny-read`: in `~/.copilot/settings.json`, set `sandbox.enabled: true`, `sandbox.userPolicy.filesystem.deniedPaths` to `~/.copilot/mcp-config.json` and `<configDir>`, and `sandbox.allowBypass: false` (its default `true` lets a blocked command re-run unsandboxed). Otherwise the agent's shell can read both.
- `key:copilot-cli.shell-env`: as `claude-code.shell-env`.

- Store credentials: `npx assetgrove keys --harness copilot-cli` asks for each `keys` store's variables without echo and writes them to the same `env`.

Limits:

- The sandbox is off by default: until `copilot-cli.deny-read` is applied, the agent's shell reads both.
- The agent's shell can reach the provider hosts.

## Codex

- `key:codex.user-scope`: `npx assetgrove keys --harness codex` writes `~/.codex/config.toml` `[mcp_servers.assetgrove]`: `command = "node"`, `args = ["<game>/node_modules/@clockgrove/assetgrove/dist/cli.js", "mcp"]` and the keys in `env`. Afterwards: quit and start Codex again; there is no in-session reload.
- `key:codex.plugin-registered`: user config cannot set a plugin server's launch command. Turn it off, keying the plugin by its quoted `name@marketplace` (`[plugins."sample@test".mcp_servers.sample] enabled = false`), and use `codex.user-scope`. Afterwards: restart Codex.
- `key:codex.shell-sandbox`: keep the shell sandboxed, with `sandbox_workspace_write.network_access` off.
- `key:codex.shell-env-policy`: set `shell_environment_policy.ignore_default_excludes = false` (its default `true` passes `KEY`, `SECRET` and `TOKEN` variables to the shell), or filter key variables in `shell_environment_policy.filters`.

- Store credentials: `npx assetgrove keys --harness codex` asks for each `keys` store's variables without echo and writes them to `env`.

Limits:

- The agent's shell can read `~/.codex/config.toml` unless the sandbox hides it, and reach the provider hosts with the network on.

## Other harnesses

- `key:other.user-scope`: edit the harness's user-level config file, never a command line: register `node <game>/node_modules/@clockgrove/assetgrove/dist/cli.js mcp` with the keys in the server's `env`. Afterwards: restart the harness or reconnect the server.
- `key:other.plugin-registered`: a secret plugin setting the harness substitutes into the server's env, else `other.user-scope`. Afterwards: restart the harness.
- `key:other.shell-env`: as `claude-code.shell-env`.

- Store credentials: set each `keys` store's variables in the server's `env` in that config file.

Limits:

- Whatever the harness does not deny, the agent's shell can read, including the key's config file.

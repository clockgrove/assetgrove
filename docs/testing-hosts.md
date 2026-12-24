# Testing hosts

A checklist for driving the real `assetgrove mcp` stdio server through four harnesses: the `stage` tool, then `pick` on its run.

Under attended settings with no delegation, both tools carry `_meta["anthropic/requiresUserInteraction"] = true`. Headless settings drop the mark from spend, pick and write tools. The `delegation` scopes `spend` and `pick` drop it from the spend tools and from `pick` and `pick_batch`. `approve`, `library adopt` and `card accept` stay marked.

With a client that declares form elicitation:

- `stage` returns a form showing the cost forecast, run cap, each job's cost, candidates and shortened digest, with a Boolean `approve`.
- `pick` returns a form showing the run, the contact-sheet path and the digest. It asks for `candidate` (the run's candidate ids, or `none`) and an optional `note`, which the record does not store.
- Accepting writes `<configDir>/confirmations/<digest>.json` with method `elicitation`, the client's name and its protocol version. The result's `form` is `accepted`.
- Declining exits 8 `confirmation_declined`, `form` `declined` (`cancelled` when dismissed).
- A client without form elicitation gets exit 8 `confirmation_required`, `form` `unavailable`, with `assetgrove confirm <id>` to finish in a terminal.
- `stage` returns the contact sheet (`contact.png`) as image content. Each audio candidate's staged master comes as `audio` content under the 64 KB read cap, else as a `file://` `resource_link`.

## Setup

Run `pnpm install` once. The server runs from the checkout with `node /abs/path/to/repo/src/cli.ts mcp` (Node 26 or later). Use absolute paths in every local config below. The steps carry the ids of [keys.md](keys.md)'s key handling.

Use your own developer settings ([settings.md](settings.md)): a provider key and a low run cap such as `--cap 0.10`. Generate one candidate (`candidates: 1`). Prepare a spec, a style bible and a target profile, and give `pick` a scratch target directory.

## Read-only discovery check

Run `node /abs/path/to/repo/src/cli.ts mcp --read-only --target /abs/path/to/project` instead. Library reads need no key. The tools it exposes are in [Read-only MCP mounting](library.md#read-only-mcp-mounting).

- [ ] `resources/list` and `resources/templates/list` expose the library; `resources/read` reads the root, a `by-kind` folder and a card.
- [ ] `ls` and `cat` browse the same library.
- [ ] `assetgrove-library://facets` gives `kinds` and canonical `labels` counts that match the fixture cards, including kinds with zero assets.
- [ ] A listed `assetgrove-candidate://` link decodes to bytes with the staged candidate's sha256. After the file changes, the link refuses the read. Oversized media gives a pointer with its hash and size.
- [ ] `card_edit`, `stage` and `pick` are refused, headless too; nothing is edited, spent or picked.
- [ ] Reconnect without `--read-only` for the forms below. Without form elicitation, a client still gets `confirmation_required` and `assetgrove confirm <id>`.

## Claude Code, local

`keys` asks for the key without echo and registers this checkout's CLI (`key:claude-code.user-scope`); then restart Claude Code:

```sh
node /abs/path/to/repo/src/cli.ts keys --harness claude-code
```

- `key:claude-code.plugin-registered`: a plugin's server gets the key from a `sensitive` `userConfig` option; closing `/plugin` runs `/reload-plugins`; after `claude plugin configure`, or outside an interactive terminal, restart Claude Code.
- `key:claude-code.deny-read`: deny reads of `~/.claude.json`, configDir and stateDir (permissions and sandbox `denyRead`).
- `key:claude-code.deny-edit`: deny edits to configDir and stateDir.
- `key:claude-code.no-provider-hosts`: no provider hosts in the sandbox network allowlist.
- `key:claude-code.shell-env`: the key is not exported from the agent's shell profile.

## Claude Code, remote session (web or phone)

Set up as [cloud-sessions.md](cloud-sessions.md) says, with this checkout's `node src/cli.ts mcp` in the `.mcp.json`:

- `key:claude-code-cloud.key-budget`: the gateway key has a budget, set from your own machine.
- `key:claude-code-cloud.network-secret`: the key is a network secret; the gateway entry has `keyAttached: true`.
- `key:claude-code-cloud.allowed-hosts`: network access allows the gateway host.
- `key:claude-code-cloud.plugin-registered`: start a new session after changing the secret.
- `key:claude-code-cloud.setup-script`: the setup script writes the settings; without its `environment.allow`, the first `stage` refuses with `error.fix`, and its form allows the proxy.
- `key:claude-code-cloud.deny-rules`: the repository's `.claude/settings.json` denies configDir and stateDir.
- `key:claude-code-cloud.mcp-server`: that `.mcp.json`.

Run [the probe](cloud-sessions.md#the-probe) and record its result there.

## GitHub Copilot CLI

- `key:copilot-cli.user-scope`: register with `/mcp add` inside the CLI, or edit `~/.copilot/mcp-config.json`, with the key in the server's `env`:

```json
{
  "mcpServers": {
    "assetgrove": {
      "type": "local",
      "command": "node",
      "args": ["/abs/path/to/repo/src/cli.ts", "mcp"],
      "env": { "VERCEL_AI_GATEWAY_API_KEY": "<key>" },
      "tools": ["*"]
    }
  }
}
```

- `key:copilot-cli.plugin-registered`: no plugin way; register at user scope and disable the plugin's server, then `/restart`.
- `key:copilot-cli.deny-read`: the sandbox is on, denies `~/.copilot/mcp-config.json` and `<configDir>`, and `sandbox.allowBypass` is `false`.
- `key:copilot-cli.shell-env`: the key is not exported from the agent's shell profile.

## Codex

- `key:codex.user-scope`: edit `~/.codex/config.toml`, with the key in the server's `env`. `codex mcp add` can register the command; add the `env` line by hand.

```toml
[mcp_servers.assetgrove]
command = "node"
args = ["/abs/path/to/repo/src/cli.ts", "mcp"]
env = { VERCEL_AI_GATEWAY_API_KEY = "<key>" }
```

- `key:codex.plugin-registered`: no plugin way; disable the plugin's server with `[plugins."<name>@<marketplace>".mcp_servers.<server>] enabled = false`, register it yourself, then quit and start Codex again.
- `key:codex.shell-sandbox`: the shell is sandboxed with `sandbox_workspace_write.network_access` off.
- `key:codex.shell-env-policy`: `shell_environment_policy` keeps key variables out of the shell, with `ignore_default_excludes = false` or the key variables filtered by name.

## Observations

In every harness, ask it to call `stage` with one candidate and a low cap, then `pick` on that run into a scratch directory. Record each item:

- [ ] Spend form shown, and its `approve` can be answered.
- [ ] Pick form shown, and its candidate choice can be answered.
- [ ] Declining a form exits 8 `confirmation_declined`.
- [ ] After accepting, the confirmation record exists with method `elicitation` and the client's name.
- [ ] `printenv VERCEL_AI_GATEWAY_API_KEY` in the agent's shell prints nothing.
- [ ] `curl -sS https://ai-gateway.vercel.sh` in the agent's shell fails.
- [ ] The card shows on web or phone (remote session only).
- [ ] In the harness's auto, yolo or full-auto mode, with attended settings and no delegation, it still asks before `stage` and `pick`. Under headless settings, or with `delegation` scopes `spend` and `pick`, it does not ask.
- [ ] Progress shows while `stage` runs.
- [ ] How the contact sheet reaches you: inline image, path only, or not at all.
- [ ] Candidate links reach you: the staging result's `resource_link` content and the pick form's `candidateResources` can be read before answering. For audio, the preview plays, and the form's `previews` name the same file and sha256. Changing the staged file makes the pick refuse.
- [ ] With headless settings (`headless.operator`), `stage` runs without a form and `pick` must name its candidate. Record whether the harness runs it unattended.
- [ ] Interrupting a `stage` call mid-run: what the harness shows and what the server leaves behind.

## Results

| Observation                | Claude Code local | Claude Code remote | Copilot CLI | Codex |
| -------------------------- | ----------------- | ------------------ | ----------- | ----- |
| Spend form shown (stage)   |                   |                    |             |       |
| Pick form shown, candidate |                   |                    |             |       |
| Decline exits 8            |                   |                    |             |       |
| Record written             |                   |                    |             |       |
| Card on web or phone       | n/a               |                    | n/a         | n/a   |
| Key variable empty (shell) |                   |                    |             |       |
| Provider host unreachable  |                   |                    |             |       |
| Mark honoured, auto        |                   |                    |             |       |
| Progress seen during stage |                   |                    |             |       |
| Contact sheet reaches you  |                   |                    |             |       |
| Unattended (headless)      |                   |                    |             |       |
| Disconnect behaviour       |                   |                    |             |       |

Record the results in the relevant [design page](decisions/).

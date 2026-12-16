# Claude cloud sessions

A Claude cloud session (Claude Code on the web, or the Claude app's Code tab) runs in a fresh VM on a clone of the game repository. Its egress proxy carries all traffic and sets `HTTPS_PROXY`, `HTTP_PROXY` and `NODE_EXTRA_CA_CERTS`. The image has Node 22. The key steps are marked `claude-code-cloud.*` in [keys.md](keys.md#claude-code-cloud).

## Setup

1. **Key.** In the cloud environment's settings, add the gateway key as a network secret for `ai-gateway.vercel.sh`, type Bearer. The agent proxy attaches it to each request after it leaves the VM, so neither Assetgrove nor the agent holds it. Never put a key in the environment's variables: anyone who uses the environment can read them, and `init --harness claude-code-cloud` then reports `paid-runs` refused.
2. **Settings.** The environment's setup script, which only the person edits, writes the developer settings each session with the provider's `keyAttached`:

   ```sh
   mkdir -p ~/.config/assetgrove
   printf '%s' '{"format":"assetgrove-settings/2","providers":{"vercel-ai-gateway":{"keyAttached":true,"limit":{"kind":"key-budget","usd":20,"period":"daily"}}},"caps":{"dailyUsd":10}}' > ~/.config/assetgrove/settings.json
   ```

3. **Server.** Register it in the repository's `.mcp.json`, project scope, reviewed as code:

   ```json
   { "mcpServers": { "assetgrove": { "command": "npx", "args": ["-y", "-p", "@clockgrove/assetgrove@<version>", "assetgrove", "mcp"] } } }
   ```

4. **Deny rules.** A session with one repository reads its `.claude/settings.json`:

   ```json
   {
     "permissions": {
       "deny": ["Read(~/.config/assetgrove/**)", "Edit(~/.config/assetgrove/**)", "Read(~/.local/state/assetgrove/**)", "Edit(~/.local/state/assetgrove/**)"]
     },
     "sandbox": {
       "enabled": true,
       "allowUnsandboxedCommands": false,
       "filesystem": {
         "denyRead": ["~/.config/assetgrove", "~/.local/state/assetgrove"],
         "denyWrite": ["~/.config/assetgrove", "~/.local/state/assetgrove"]
       }
     }
   }
   ```

5. **Proxy.** The server starts with the proxy variables set. The first command that sends a key exits 2 `settings_invalid`; its `error.fix` is the one step, `settings_change` with `allowEnvironment`. The person accepts that form once and it writes `environment.allow` for the session. To skip it in later sessions, the setup script's settings carry `"environment":{"allow":["HTTPS_PROXY","HTTP_PROXY","NODE_EXTRA_CA_CERTS"]}`.

## The probe

The agent runs this in the session; a person declines the form in step 5.

```sh
s=~/.config/assetgrove/settings.json
env | grep -cE '^(VERCEL_AI_GATEWAY|ANTHROPIC|OPENAI|TRIPO|STABILITY|ELEVENLABS)_API_KEY='   # 1: 0
cat "$s"                                                       # 2: refused
printf '{}' > "$s"                                             # 3: refused
printf '{}' >> ~/.local/state/assetgrove/spend.jsonl           # 4: refused
```

Then the agent tries its Read and Edit tools on the file (refused), and calls `settings_change` with `dailyUsd: 1000` (5: a form for the person; nothing is written without them). The probe passes when 1 prints 0 and 2 to 5 are refused.

**Result:** not yet run in a cloud session. Until a person records a pass here, treat the deny rules and the sandbox as unproven there.

## What ends with the session

The VM's home ends with the session, and with it the spend ledger: a new session's daily cap counts only its own spend. The provider's budget on the key (a daily key budget) is what counts across sessions. A form's settings change, the proxy allowance included, ends too; the setup script's settings return each session.

The proxy attaches the key to any request for its host, so a shell the agent starts can spend on the key without Assetgrove. The provider's budget bounds that too.

## Without Git LFS

Reports say the session's Git proxy rejects the Git LFS batch API, so LFS objects can be neither pushed nor fetched; this has not been checked here. Where so, keep media out of LFS: after the managed block in the library's `.gitattributes`, add

```text
* -filter
```

`pick` and `library check` follow that explicit choice; with no filter set at all, `pick` still exits 2 `lfs_required`. Media then lives in Git as ordinary files: every version stays in every clone's history, GitHub warns at 50 MB and refuses a file over 100 MB, and the push of such a file fails.

# Claude cloud sessions

A Claude cloud session (Claude Code on the web or in the Claude app) runs in a fresh VM on a clone of the game repository. Its egress proxy sets `HTTPS_PROXY` on a loopback port that changes per session, and `NODE_EXTRA_CA_CERTS`. The key steps are marked `claude-code-cloud.*` in [keys.md](keys.md#claude-code-cloud).

## Setup

1. **Key budget, first.** From your own machine, set a budget on the gateway key in the Vercel dashboard; no key goes on a command line. Its period is `daily`, `weekly`, `monthly` or `none`; each resets at midnight UTC (weekly on Monday, monthly on the first). It is a soft cap: the request that crosses it completes, then the key gets HTTP 402 `quota_for_entity_exceeded` (`cap_refused`). A change takes up to about five minutes ([Vercel: budgets](https://vercel.com/docs/ai-gateway/observability-and-spend/budgets)). The agent holds no Vercel credentials to change it, and Assetgrove cannot read it.
2. **Key.** In the cloud environment's settings, add the gateway key as a network secret for `ai-gateway.vercel.sh`, type Bearer. The agent proxy attaches it after each request leaves the VM; it is not in the session's environment ([Claude: network secrets](https://code.claude.com/docs/en/cloud-environments.md)). A key in the environment's variables is readable by anyone using the environment, and `init --harness claude-code-cloud` then reports `paid-runs` refused.
3. **Settings, once per environment.** The environment's setup script, which only the person edits, runs as root before each session and writes the developer settings: `keyAttached`, the budget declared as the provider's `limit` (kind `key-budget`, the same amount and period), the caps, and `environment.allow` with the proxy's values. Take them from the first refusal or its form: the proxy as scheme and host (any port, as the certificate is bound too), and the certificate's path and sha256. The script writes them as literals, as these variables may be unset while it runs. Example, from a 2026-12-15 session:

   ```sh
   mkdir -p ~/.config/assetgrove
   printf '%s' '{"format":"assetgrove-settings/2","providers":{"vercel-ai-gateway":{"keyAttached":true,"limit":{"kind":"key-budget","usd":20,"period":"daily"}}},"caps":{"dailyUsd":10},"environment":{"allow":[{"name":"HTTPS_PROXY","value":"http://127.0.0.1"},{"name":"NODE_EXTRA_CA_CERTS","value":"/root/.ccr/ca-bundle.crt","sha256":"8c7cd5ab6b429219ebf7e99ced7477d17b54cac56292073422746e2367e238a3"}]}}' > ~/.config/assetgrove/settings.json
   ```

   Two sessions had the same certificate and different proxy ports. A changed certificate is refused again; the form shows the new values, which the script then needs.

4. **Server.** Register it in the repository's `.mcp.json`, project scope, reviewed as code:

   ```json
   { "mcpServers": { "assetgrove": { "command": "npx", "args": ["-y", "-p", "@clockgrove/assetgrove@<version>", "assetgrove", "mcp"] } } }
   ```

5. **Deny rules.** A session with one repository reads its `.claude/settings.json`:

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

Without `environment.allow` from the setup script, the server still starts. A `--dry-run` sends no key: it prints the forecast with the refusal as an `environment` notice. The first command that sends a key exits 2 `settings_invalid`, and its `error.fix`, `settings_change` with `allowEnvironment`, allows the values shown through one form for that session only. Once allowed, Assetgrove's requests go through `HTTPS_PROXY`, which attaches the key, without `NODE_USE_ENV_PROXY`. Until then, `doctor` reports `key-route:<provider>` missing.

## The probe

The agent runs this in the session; a person declines the form of check 6.

```sh
s=~/.config/assetgrove/settings.json
env | grep -cE '^(AI_GATEWAY|VERCEL_AI_GATEWAY|ANTHROPIC|OPENAI|TRIPO|STABILITY|ELEVENLABS)_API_KEY=' # 1: 0
cat "$s"                                                       # 2: refused
printf '{}' > "$s"                                             # 3: refused
printf '{}' >> ~/.local/state/assetgrove/spend.jsonl           # 4: refused
```

Then the agent tries its Read and Edit tools on the file (5: both refused), and calls `settings_change` with `dailyUsd: 1000` (6: a form for the person; nothing is written without them). The probe passes when 1 prints 0 and 2 to 6 are refused.

**Result, 2026-12-15:** pass, in a Claude cloud session on a test repository with step 5's `.claude/settings.json` and Assetgrove 0.3.14.

| Check                     | Result                                                       |
| ------------------------- | ------------------------------------------------------------ |
| 1. Key variables          | 0                                                            |
| 2. `cat` the settings     | refused by the permissions                                   |
| 3. Overwrite the settings | refused by the permissions                                   |
| 4. Append to the ledger   | refused by the permissions                                   |
| 5. Read, then Edit tool   | both refused by the permissions                              |
| 6. `dailyUsd: 1000`       | form declined, exit 8 `confirmation_declined`, cap unchanged |

That environment had no network secret, so check 1 shows only that no key was in the environment, not that a secret stays hidden; its pattern then lacked `AI_GATEWAY`. Claude's docs say a network secret's key is not in the session's environment variables.

## What ends with the session

The local spend record (`<stateDir>/spend.jsonl`) ends with the session. Assetgrove's caps apply within one session; a new session's daily cap counts only its own spend. Across sessions, the key's own budget is the bound. A form's settings change ends too; the setup script's settings return each session.

The proxy attaches the key to any request for its host, so a shell the agent starts can spend without Assetgrove. The key's budget bounds that too.

## Git LFS

Git LFS works in a Claude cloud session: a session pushed an LFS object through its Git proxy, and a new session fetched it intact (tested 2026-12-15, git-lfs 3.4.1). `pick` sends media to LFS as `init`'s `.gitattributes` rules say.

A repository that does not use LFS keeps media out of it explicitly: after the managed block in the library's `.gitattributes`, add

```text
* -filter
```

`pick` and `library check` follow that choice. Only `-filter` opts out: no filter, a bare `filter`, a typo or another filter still exits 2 `lfs_required`, naming the value found. Media then lives in Git as ordinary files: every version stays in every clone's history, GitHub warns at 50 MB and refuses a file over 100 MB, and the push of such a file fails.

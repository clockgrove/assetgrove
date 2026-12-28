# Claude cloud sessions

A Claude cloud session (Claude Code on the web or in the Claude app) runs in a fresh VM on a clone of the game repository. Its egress proxy sets `HTTPS_PROXY` on a loopback port that changes per session, and `NODE_EXTRA_CA_CERTS`. The key steps are marked `claude-code-cloud.*` in [keys.md](keys.md#claude-code-cloud).

[Cloudflare AI Gateway](cloudflare.md) needs two environment variables and cannot use this session’s attached key. Use it from a local server.

## Setup

1. **Key budget, first.** From your own machine, set a budget on the gateway key in the Vercel dashboard; no key goes on a command line. Its period is `daily`, `weekly`, `monthly` or `none`; each resets at midnight UTC (weekly on Monday, monthly on the first). It is a soft cap: the request that crosses it completes, then the key gets HTTP 402 `quota_for_entity_exceeded` (`cap_refused`). A change takes up to about five minutes ([Vercel: budgets](https://vercel.com/docs/ai-gateway/observability-and-spend/budgets)). The agent holds no Vercel credentials to change it, and Assetgrove cannot read it. An OpenRouter key's limit and reset are set on its key page instead, and `settings check` verifies them ([openrouter.md](openrouter.md)).
2. **Key.** In the cloud environment's settings, add the gateway key as a network secret for `ai-gateway.vercel.sh`, type Bearer; an OpenRouter, Tripo, Stability or OpenAI key works the same way for its host. The agent proxy attaches it after each request leaves the VM; it is not in the session's environment ([Claude: network secrets](https://code.claude.com/docs/en/cloud-environments.md)). A key in the environment's variables is readable by anyone using the environment, and `init --harness claude-code-cloud` then reports `paid-runs` refused.
3. **Settings, once per environment.** The environment's setup script, which only the person edits, runs as root before each session and writes the developer settings: `keyAttached`, the budget declared as the provider's `limit` (kind `key-budget`, the same amount and period), and the caps. No `environment.allow`: with `keyAttached` the process holds no key, so the session's proxy and certificate are not refused. Example:

   ```sh
   mkdir -p ~/.config/assetgrove
   printf '%s' '{"format":"assetgrove-settings/2","providers":{"vercel-ai-gateway":{"keyAttached":true,"limit":{"kind":"key-budget","usd":20,"period":"daily"}}},"caps":{"dailyUsd":10}}' > ~/.config/assetgrove/settings.json
   ```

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

Assetgrove sends its requests through `HTTPS_PROXY`, which attaches the key; `NODE_USE_ENV_PROXY` is not needed. `doctor` reports `key-route:<provider>` ok once it does. A provider key in the session's environment changes that: the proxy could redirect it, so each command that sends it exits 2 `settings_invalid` until `environment.allow` binds the proxy's values (its `error.fix`: one form, for that session only). A `--dry-run` sends no key and gets an `environment` notice instead.

The environment's network access allows each host in the `claude-code-cloud.allowed-hosts` step: each provider's API and its download hosts, such as Tripo's `tripo-data.rg1.data.tripo3d.com` beside `openapi.tripo3d.ai`. A failed download names the host to allow.

## The probe

The agent runs this in the session; a person declines the form of check 6.

```sh
s=~/.config/assetgrove/settings.json
env | grep -cE '^((AI_GATEWAY|VERCEL_AI_GATEWAY|OPENROUTER|ANTHROPIC|OPENAI|TRIPO|STABILITY|ELEVENLABS)_API_KEY|CLOUDFLARE_(API_TOKEN|ACCOUNT_ID))=' # 1: 0
cat "$s"                                                       # 2: refused
printf '{}' > "$s"                                             # 3: refused
printf '{}' >> ~/.local/state/assetgrove/spend.jsonl           # 4: refused
```

Then the agent tries its Read and Edit tools on the file (5: both refused), and calls `settings_change` with `dailyUsd: 1000` (6: a form for the person; nothing is written without them). The probe passes when 1 prints 0 and 2 to 6 are refused.

**Result:** pass, in a Claude cloud session on a test repository with step 5's `.claude/settings.json`.

| Check                     | Result                                                       |
| ------------------------- | ------------------------------------------------------------ |
| 1. Key variables          | 0                                                            |
| 2. `cat` the settings     | refused by the permissions                                   |
| 3. Overwrite the settings | refused by the permissions                                   |
| 4. Append to the ledger   | refused by the permissions                                   |
| 5. Read, then Edit tool   | both refused by the permissions                              |
| 6. `dailyUsd: 1000`       | form declined, exit 8 `confirmation_declined`, cap unchanged |

That environment had no network secret, so check 1 shows only that no key was in the environment, not that a secret stays hidden. Claude's docs say a network secret's key is not in the session's environment variables.

## What ends with the session

The local spend record (`<stateDir>/spend.jsonl`) ends with the session. Assetgrove's caps apply within one session; a new session's daily cap counts only its own spend. Across sessions, the key's own budget is the bound. A form's settings change ends too; the setup script's settings return each session.

The proxy attaches the key to any request for its host, so a shell the agent starts can spend without Assetgrove. The key's budget bounds that too.

## Bucket-scoped store credentials

A cloud session may hold a store credential as environment variables (the names a store's `auth.env` gives) only when the credential is scoped to one bucket and that bucket has versioning or a lock (object lock), so a stolen or misused credential cannot destroy history. Add them in the environment's variables, never in a file in the repository. This differs from provider keys, which stay network secrets ([storage.md](storage.md#store-credentials)).

For a [prune report](storage.md#pruning-the-media-store), grant list and read access only. A shallow checkout cannot prove which objects are unused. Apply from a complete clone with the same report and all mapped repositories present. Keep version deletion out of the session's grants. A bucket lock can refuse an individual delete.

Bucket protection preserves history. Anyone with a [review link](storage.md#review-links) can still read that version, so keep the URL out of session logs. Even in a cloud session, only a person can confirm `storage share`.

## Keeping a run

Use a dedicated archive prefix with the [bucket safeguards](#bucket-scoped-store-credentials) above. The archive includes unpicked media and prompts. By default, run `assetgrove runs push <run-id>` for each run you want to keep before the session ends.

If the session might end mid-run, confirm [automatic archiving](storage.md#automatic-archiving) before starting. Each staged candidate then survives in the archive as soon as its upload completes. If the result lists `archiveFailures`, retry with `runs push` while the local files remain available.

On another machine, select that archive with read and list access and [fetch the run before picking](storage.md#run-archives). The session's spend ledger stays behind.

Use `assetgrove runs list --remote` to check what survived. Keep delete credentials out of generation sessions. [Remove archived runs](storage.md#removing-archived-runs) from a machine where a person can review and confirm the report.

## Git LFS

Git LFS works in a Claude cloud session: a session pushed an LFS object through its Git proxy, and a new session fetched it intact. `pick` sends media to LFS as `init`'s `.gitattributes` rules say.

A repository that does not use LFS keeps media out of it explicitly: after the managed block in the library's `.gitattributes`, add

```text
* -filter
```

`pick` and `library check` follow that choice. Only `-filter` opts out: no filter, a bare `filter`, a typo or another filter still exits 2 `lfs_required`, naming the value found. Media then lives in Git as ordinary files: every version stays in every clone's history, GitHub warns at 50 MB and refuses a file over 100 MB, and the push of such a file fails.

# What is sent where

Read this when the person asks what leaves their machine, when a host is blocked, or to write a network allowlist. `init` and `doctor` give the hosts for the providers in use, download hosts included.

- Assetgrove has no service of its own. It reaches only the hosts below; with `--provider-script`, model calls reach none. `pick` and `write-families` run the target's validator command locally.
- Reference pictures and photos leave without their metadata (where, when and on what device they were taken). An image marked `use: local` is never sent.
- `init`'s `providers` say what each service `receives`. Tell the person that before the first photo goes.
- In a Claude cloud session a blocked host fails with `CONNECT tunnel failed, response 403`, and a failed download names its host. See [cloud sessions](cloud-session.md).

## Hosts

| Host | Reached by |
| --- | --- |
| `ai-gateway.vercel.sh` | Paid commands (those `estimate` takes) whose routes are on the gateway. A `baseURL` on the gateway entry in the settings moves it. |
| `openrouter.ai`, `api.openai.com`, `api.anthropic.com`, `api.stability.ai`, `api.elevenlabs.io` | Only operations the settings route to that adapter. |
| `api.cloudflare.com` | Cloudflare AI Gateway calls. Media downloads without credentials also reach `examples.aig.cloudflare.com` or `pub-04a6d208d361438ea01b797e6973bd19.r2.dev`. |
| `openapi.tripo3d.ai`, `tripo-data.rg1.data.tripo3d.com` for downloads | `stage` of a `character-3d` or `prop-3d` spec. |
| Each Vercel, OpenRouter or Tripo key | `spend check` and `settings check`, to read the balance. Free. |
| `api.elevenlabs.io` (`GET /v1/user/subscription`) | When that provider is configured: `doctor`, the plan step of a request with a job routed to it (`--dry-run` too), and each call. |
| Each provider with a pending cost lookup | `spend reconcile`, and the start of each paid run. Free. |
| The store `storage.store` names (a Git address, or a `storage.stores` entry's URI host) | The `storage` commands that move, share, prune or evict media, `storage status --remote`, `storage whoami` (a git store only when probed), and `doctor` without `--offline`. |
| The archive store `storage.runs` names | `runs push`, `runs fetch`, `runs remove` and `runs list --remote`; each paid run, when archiving is automatic. |
| The repository's Git LFS host | `storage fetch` and `storage evict` of public media. |
| `registry.npmjs.org` | `extensions add`, to find and install a pack. |
| The hosts a pack's setup names | `extensions add` and `extensions setup`. |
| `api.github.com` | `githubApproval` confirmations. |
| The download origin of each listed pack's setup (`HEAD`, such as `huggingface.co`, `github.com`) | `doctor` without `--offline`, when a listed pack declares them. Free. |

## Proxies

A proxy or TLS variable such as `HTTPS_PROXY` or `NODE_EXTRA_CA_CERTS` could redirect a key, so a command that sends one exits 2 `settings_invalid` until the person allows it. `error.fix` is the `settings_change` call to propose. See [the environment](https://github.com/clockgrove/assetgrove/blob/main/docs/settings.md#environment).
